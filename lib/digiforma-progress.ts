import type { SupabaseClient } from '@supabase/supabase-js';
import { digiformaSessionProgress, type DigiformaProgress } from '@/lib/digiforma';
import { readDfLinks } from '@/lib/digiforma-links';
import { parisNowKey } from '@/lib/paris-time';

export type { DigiformaProgress };

/** Résumé court pour la carte du planning (vide : rien à signaler). */
export function progressSummary(p: DigiformaProgress | null | undefined): { text: string; ok: boolean } | null {
  if (!p) return null;
  // Demi-journées commencées (en cours comprise) où il manque des signatures de stagiaires.
  const m = p.halves.filter((h) => h.missing.length);
  const trainerMissing = p.halves.filter((h) => h.trainerSigned === false).length;
  const morning = m.filter((h) => h.half === 'matin').reduce((n, h) => n + h.missing.length, 0);
  const afternoon = m.filter((h) => h.half === 'apres-midi').reduce((n, h) => n + h.missing.length, 0);
  const parts: string[] = [];
  if (trainerMissing) parts.push(`formateur ${trainerMissing} demi-journée${trainerMissing > 1 ? 's' : ''}`);
  if (morning + afternoon) parts.unshift(`${morning + afternoon} émarg. à signer (${[morning ? `${morning} matin` : '', afternoon ? `${afternoon} ap.-midi` : ''].filter(Boolean).join(' · ')})`);
  if (p.satisfaction && p.satisfaction.expected) {
    const left = p.satisfaction.expected - p.satisfaction.done;
    if (left > 0) parts.push(`satisfaction ${p.satisfaction.done}/${p.satisfaction.expected}`);
  }
  // Seulement ce qui reste à faire : rien sur la carte quand tout est fait.
  if (parts.length) return { text: `Digiforma : ${parts.join(' · ')}`, ok: false };
  return null;
}

/** Session Digiforma d'une session du planning (référence ou module placé). */
export async function dfIdsOf(supabase: SupabaseClient, sessions: { id: string; digiforma_ref: string | null }[]) {
  const out = new Map<string, string>();
  for (const s of sessions) {
    const base = String(s.digiforma_ref || '').split(':')[0].trim();
    if (base && !/^https?/i.test(base)) out.set(s.id, base);
  }
  const rest = sessions.filter((s) => !out.has(s.id)).map((s) => s.id);
  if (rest.length) {
    const { data } = await supabase.from('digiforma_modules').select('df_session_id, placed_session_id').in('placed_session_id', rest);
    for (const r of (data as any[]) || []) if (!out.has(r.placed_session_id)) out.set(r.placed_session_id, String(r.df_session_id));
  }
  return out;
}

/**
 * Relit sur Digiforma ce qui reste à faire (émargements, satisfaction) pour les
 * sessions commencées (jusqu'à 14 jours après la fin) qui ont un lien Digiforma
 * « Accès formateur ». ids : seulement ces sessions.
 */
/** Tout est fait sur Digiforma : session finie, chaque demi-journée signée (formateur compris), satisfaction faite. */
export function allDoneOnDigiforma(p: DigiformaProgress, ended: boolean) {
  // Plus aucune demi-journée à venir (ou session finie), et tout est signé / répondu.
  if (!(ended || p.allStarted) || !p.signaturesAvailable || !p.halves.length) return false;
  if (p.halves.some((h) => h.missing.length || h.trainerSigned === false)) return false;
  if (p.satisfaction && p.satisfaction.expected && p.satisfaction.done < p.satisfaction.expected) return false;
  return true;
}

/** Case « C'est fait sur Digiforma » cochée d'office (tous les liens de la session) quand tout est fait. */
async function autoCheckDone(supabase: SupabaseClient, sessionId: string, linkIds: string[]) {
  if (!linkIds.length) return false;
  const { data: cur } = await supabase.from('session_forms').select('data, completed').eq('session_id', sessionId).eq('kind', 'digiforma').maybeSingle();
  if ((cur as any)?.completed) return false;
  const now = new Date().toISOString();
  const done = Object.fromEntries(linkIds.map((id) => [id, true]));
  const { error } = await supabase.from('session_forms').upsert(
    { session_id: sessionId, kind: 'digiforma', data: { done, auto: true }, completed: true, completed_at: now, updated_at: now },
    { onConflict: 'session_id,kind' }
  );
  return !error;
}

export async function refreshDigiformaProgress(
  supabase: SupabaseClient,
  opts: { ids?: string[]; deadline?: number; maxAgeMs?: number } = {}
): Promise<{ updated: number; error?: string; checked?: number; data?: Record<string, DigiformaProgress> }> {
  const today = new Date().toISOString().slice(0, 10);
  const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
  let q = supabase.from('sessions').select('id, start_at, end_at, digiforma_ref, digiforma_docs_url, digiforma_links').lte('start_at', `${today}T23:59:59`).gte('end_at', `${since}T00:00:00`);
  if (opts.ids?.length) q = q.in('id', opts.ids);
  const { data: rows, error } = await q.limit(200);
  if (error) return { updated: 0, error: error.message };
  // Lien Digiforma « Accès formateur » renseigné (pas « Pas de lien »).
  const linked = ((rows as any[]) || []).filter((s) => readDfLinks(s).length);
  const ids = await dfIdsOf(supabase, linked);
  const nowKey = parisNowKey();
  // Relu il y a peu (actualisation en direct) : on garde la lecture récente.
  const fresh = new Map<string, any>();
  if (opts.maxAgeMs && linked.length) {
    const { data: prev } = await supabase.from('digiforma_progress').select('session_id, data, updated_at').in('session_id', linked.map((s) => s.id));
    for (const r of (prev as any[]) || []) if (Date.now() - new Date(r.updated_at).getTime() < opts.maxAgeMs) fresh.set(r.session_id, r.data);
  }
  let updated = 0;
  let checked = 0;
  const data: Record<string, DigiformaProgress> = {};
  for (const s of linked) {
    if (fresh.has(s.id)) {
      data[s.id] = fresh.get(s.id);
      // Lecture récente : la case « C'est fait » est quand même vérifiée.
      if (allDoneOnDigiforma(data[s.id], String(s.end_at).slice(0, 16) <= nowKey) && (await autoCheckDone(supabase, s.id, readDfLinks(s).map((l) => l.id)))) checked++;
      continue;
    }
    if (opts.deadline && Date.now() > opts.deadline) break;
    const df = ids.get(s.id);
    if (!df) continue;
    try {
      const p = await digiformaSessionProgress(df, String(s.start_at).slice(0, 10), String(s.end_at).slice(0, 10), nowKey);
      const { error: e } = await supabase.from('digiforma_progress').upsert({ session_id: s.id, df_session_id: df, data: p, updated_at: new Date().toISOString() }, { onConflict: 'session_id' });
      if (e) return { updated, error: /digiforma_progress|schema cache|does not exist/i.test(e.message) ? 'Exécute d’abord la migration 81 (supabase/migration_phase81.sql) dans Supabase.' : e.message };
      updated++;
      data[s.id] = p;
      if (allDoneOnDigiforma(p, String(s.end_at).slice(0, 16) <= nowKey) && (await autoCheckDone(supabase, s.id, readDfLinks(s).map((l) => l.id)))) checked++;
    } catch {
      // session introuvable ou API indisponible : on passe
    }
  }
  return { updated, checked, data };
}
