import type { SupabaseClient } from '@supabase/supabase-js';
import QRCode from 'qrcode';
import { digiformaExtranetLinks } from '@/lib/digiforma';
import { readDfLinks, isDfNone } from '@/lib/digiforma-links';
import { dfIdsOf } from '@/lib/digiforma-progress';

export type ExtranetQr = { name: string; firstName: string; lastName: string; url: string; svg: string };

const key = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()
    .split(' ')
    .sort()
    .join(' ');

/**
 * QR codes d'accès à l'extranet Digiforma des stagiaires d'une session :
 * seulement si le lien Digiforma « Accès formateur » est renseigné. Les liens
 * viennent de Digiforma (un par stagiaire), les QR codes sont générés ici.
 */
async function loadExtranetQrsUnsafe(
  supabase: SupabaseClient,
  sessionId: string
): Promise<{ ok: true; title: string; period: string; qrs: ExtranetQr[] } | { ok: false; error: string }> {
  if (!process.env.DIGIFORMA_API_TOKEN) return { ok: false, error: 'Digiforma n’est pas connecté.' };
  let { data: s, error } = await supabase.from('sessions').select('id, title, start_at, end_at, digiforma_ref, digiforma_docs_url, digiforma_links').eq('id', sessionId).maybeSingle();
  if (error) ({ data: s } = await supabase.from('sessions').select('id, title, start_at, end_at, digiforma_ref, digiforma_docs_url').eq('id', sessionId).maybeSingle());
  if (!s) return { ok: false, error: 'Session introuvable.' };
  if (isDfNone(s as any) || !readDfLinks(s as any).length) return { ok: false, error: 'Ajoute d’abord le lien Digiforma « Accès formateur » de la session.' };
  const df = (await dfIdsOf(supabase, [s as any])).get(sessionId);
  if (!df) return { ok: false, error: 'Session Digiforma introuvable (référence ou module placé).' };
  const res = await digiformaExtranetLinks(df);
  if (!res.available) return { ok: false, error: 'L’API Digiforma de ce compte ne donne pas les liens d’accès des stagiaires.' };

  // Stagiaires de la session du planning (validés) : seulement eux, s'ils sont reconnus.
  const { data: rows } = await supabase.from('session_trainees').select('status, trainees(*)').eq('session_id', sessionId);
  const mine = ((rows as any[]) || []).filter((r) => r.status === 'validee').map((r) => (Array.isArray(r.trainees) ? r.trainees[0] : r.trainees)).filter(Boolean);
  const ids = new Set(mine.map((t) => String(t.digiforma_id || '')).filter(Boolean));
  const mails = new Set(mine.map((t) => String(t.email || '').trim().toLowerCase()).filter(Boolean));
  const names = new Set(mine.flatMap((t) => [key(t.full_name || ''), key(`${t.first_name || ''} ${t.last_name || ''}`)]).filter(Boolean));
  const ofSession = res.links.filter((l) => ids.has(l.traineeId) || (l.email && mails.has(l.email.trim().toLowerCase())) || names.has(key(`${l.firstName || ''} ${l.lastName}`)));
  const list = ofSession.length ? ofSession : res.links;

  const qrs: ExtranetQr[] = [];
  for (const l of list) {
    const svg = await QRCode.toString(l.url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#111111', light: '#ffffff' } });
    qrs.push({ name: `${(l.lastName || '').toUpperCase()} ${l.firstName || ''}`.trim(), firstName: l.firstName || '', lastName: (l.lastName || '').toUpperCase(), url: l.url, svg });
  }
  const fr = (iso: string) => new Date(iso.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const st = String((s as any).start_at);
  const en = String((s as any).end_at);
  return { ok: true, title: (s as any).title, period: st.slice(0, 10) === en.slice(0, 10) ? fr(st) : `du ${fr(st)} au ${fr(en)}`, qrs };
}

/** Même chose, sans jamais faire planter la page : l'erreur est renvoyée en message. */
export async function loadExtranetQrs(
  supabase: SupabaseClient,
  sessionId: string
): Promise<{ ok: true; title: string; period: string; qrs: ExtranetQr[] } | { ok: false; error: string }> {
  try {
    return await loadExtranetQrsUnsafe(supabase, sessionId);
  } catch (e: any) {
    return { ok: false, error: `Lecture Digiforma impossible : ${String(e?.message || e).slice(0, 300)}` };
  }
}
