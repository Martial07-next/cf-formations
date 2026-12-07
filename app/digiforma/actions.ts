'use server';

import { revalidatePath } from 'next/cache';
import { createClient, getCurrentProfile } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { runDigiformaSync } from '@/lib/digiforma-sync';
import { requireManager, FORBIDDEN } from '@/lib/auth';
import { placeModuleRow } from '@/lib/digiforma-place';

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * Placer un module Digiforma sur le planning : la session est créée (dates du
 * module, vrais stagiaires à jour), rattachée à sa formation et à son parcours,
 * puis sa fiche s'ouvre pour choisir la salle et le formateur.
 */
export async function placeDigiformaModule(
  key: string,
  templateId: string | null = null,
  programId: string | null = null,
  choice?: { roomId: string | null; trainerId: string | null; intra?: { name: string; address: string | null } | null },
  /** Assistant « Placer » : nom de la session et réglages (enregistrés pour cette session seulement). */
  extra?: { title?: string | null; settings?: Record<string, unknown> | null }
): Promise<Result<{ sessionId: string; warning?: string; settingsWarning?: string; linkAdded?: boolean }>> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { data: m, error } = await supabase.from('digiforma_modules').select('*').eq('key', key).maybeSingle();
  if (error) return { ok: false, error: 'Exécute d’abord la migration 57 (supabase/migration_phase57.sql) dans Supabase.' };
  if (!m) return { ok: false, error: 'Module introuvable : relance la synchronisation Digiforma.' };
  const prog = programId || (m as any).program_id || null;
  // INTRA (chez le client) : lieu propre à cette formation, comme « Formation extérieure (INTRA) ».
  const intraName = String(choice?.intra?.name || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (choice?.intra && !intraName) return { ok: false, error: 'Indique l’entreprise (ou le lieu) de la formation INTRA.' };
  // Salle / formateur choisis : vérifiés AVANT de créer (salle prise, formateur déjà sur une autre session, absent…).
  if (choice && (choice.roomId || choice.trainerId)) {
    const { groupOf } = await import('@/lib/digiforma-place');
    const { findSessionConflict } = await import('@/lib/session-form');
    const { rows } = await groupOf(supabase, m, prog);
    const startAt = rows.map((x) => x.start_at).sort()[0];
    const endAt = rows.map((x) => x.end_at).sort().reverse()[0];
    const { data: holding } = await supabase.from('rooms').select('id').eq('is_holding', true).maybeSingle();
    const clash = await findSessionConflict(supabase, { room_id: intraName ? (holding as any)?.id : choice.roomId || (holding as any)?.id, trainer_id: choice.trainerId || null, start_at: startAt, end_at: endAt });
    if (clash) return { ok: false, error: clash };
  }
  let intraRoom: string | null = null;
  if (intraName) {
    const address = String(choice?.intra?.address || '').trim().slice(0, 240) || null;
    const { data: room, error: re } = await supabase.from('rooms').insert({ name: intraName, location: address, capacity: 12, status: 'exterieur', is_holding: false }).select('id').single();
    if (re || !room) return { ok: false, error: /rooms_status_check|status/i.test(re?.message || '') ? 'Exécute d’abord la migration 44 (supabase/migration_phase44.sql) dans Supabase.' : re?.message || 'Lieu INTRA impossible à créer.' };
    intraRoom = (room as any).id;
  }
  const placeChoice = choice ? { roomId: intraRoom || choice.roomId, trainerId: choice.trainerId } : undefined;
  const r = await placeModuleRow(supabase, m, templateId, prog, undefined, placeChoice);
  if (!r.ok && intraRoom) await supabase.from('rooms').delete().eq('id', intraRoom);
  // Parcours choisi : retenu pour tous les modules de cette session Digiforma (semaines suivantes, stages).
  if (r.ok && prog) await supabase.from('digiforma_modules').update({ program_id: prog }).eq('df_session_id', (m as any).df_session_id);
  if (!r.ok) return r;
  // Nom choisi dans l'assistant (par défaut celui de Digiforma).
  const title = String(extra?.title || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (title) await supabase.from('sessions').update({ title }).eq('id', r.sessionId);
  // Réglages propres à la session : copie de la formation (ou formation vierge), jamais le catalogue.
  let settingsWarning: string | undefined;
  const settings = extra?.settings && typeof extra.settings === 'object' ? extra.settings : null;
  if (settings && (Object.keys(settings).length || !templateId)) {
    const { ensureSessionSettings } = await import('@/app/sessions/[id]/settings-actions');
    const { settingsToColumns } = await import('@/lib/session-smart');
    const own = await ensureSessionSettings(r.sessionId);
    if (!own.ok) settingsWarning = own.error;
    else if (Object.keys(settings).length) {
      // Colonnes absentes (migration pas faite) : retirées une à une, le reste est enregistré.
      let cols = settingsToColumns(settings as any);
      for (let i = 0; i < 12 && Object.keys(cols).length; i++) {
        const { error: ue } = await supabase.from('templates').update(cols).eq('id', own.template.id);
        if (!ue) break;
        const bad = Object.keys(cols).find((c) => ue.message.includes(c));
        if (!bad) {
          settingsWarning = `Réglages non enregistrés : ${ue.message}`;
          break;
        }
        const { [bad]: _drop, ...rest } = cols;
        cols = rest;
      }
    }
  }
  // Formateur reconnu parmi les intervenants Digiforma : son lien d'accès est ajouté.
  const { autoTrainerLink } = await import('@/lib/trainer-link');
  const linked = (await autoTrainerLink(supabase, r.sessionId)) === 'added';
  revalidatePath('/');
  revalidatePath(`/sessions/${r.sessionId}`);
  return { ...r, ...(settingsWarning ? { settingsWarning } : {}), ...(linked ? { linkAdded: true } : {}) };
}

/** Assistant « Placer » : réglages de la formation du catalogue choisie (valeurs de départ). */
export async function templateDefaults(id: string): Promise<Result<{ template: any }>> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { data } = await supabase.from('templates').select('*').eq('id', id).maybeSingle();
  if (!data) return { ok: false, error: 'Formation introuvable.' };
  return { ok: true, template: data };
}

/** Retirer un module de la liste « à placer » (introuvable, inutile) ou le remettre. */
export async function dismissDigiformaModule(key: string, on: boolean): Promise<Result> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { error } = await supabase.from('digiforma_modules').update({ covered_by: on ? 'dismissed' : null }).eq('key', key);
  if (error) return { ok: false, error: 'Exécute d’abord la migration 58 (supabase/migration_phase58.sql) dans Supabase.' };
  revalidatePath('/');
  return { ok: true };
}

/** Supprimer une session créée depuis Digiforma qu'on ne retrouve pas (salle jamais choisie). */
export async function deleteDigiformaSession(sessionId: string): Promise<Result> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  await supabase.from('digiforma_modules').update({ placed_session_id: null, covered_by: 'dismissed' }).eq('placed_session_id', sessionId);
  const { error } = await supabase.from('sessions').delete().eq('id', sessionId);
  if (error) return { ok: false, error: error.message };
  revalidatePath('/');
  return { ok: true };
}

/** Écart minimum entre deux synchronisations automatiques (ouverture / actualisation du planning). */
const AUTO_SYNC_MINUTES = 2;

/**
 * Synchronisation Digiforma lancée par l'ouverture ou l'actualisation du
 * planning, en arrière-plan. Une seule à la fois pour toute l'équipe (verrou
 * en base sur la date de la dernière synchronisation) et au plus une toutes
 * les 2 minutes : plusieurs onglets ouverts ne la lancent pas en double.
 * Durée limitée : ce qui n'a pas pu être lu est repris au passage suivant.
 */
export async function autoSyncDigiforma(): Promise<{ ran: boolean; changed: number }> {
  const none = { ran: false, changed: 0 };
  if (!process.env.DIGIFORMA_API_TOKEN) return none;
  const profile = await getCurrentProfile();
  if (!profile) return none;
  try {
    const admin = createAdminClient();
    const threshold = new Date(Date.now() - AUTO_SYNC_MINUTES * 60000).toISOString();
    const { data, error } = await admin
      .from('app_settings')
      .update({ digiforma_last_sync: new Date().toISOString() })
      .eq('id', true)
      .or(`digiforma_last_sync.is.null,digiforma_last_sync.lt.${threshold}`)
      .select('id');
    if (error || !data?.length) return none;
    const r = await runDigiformaSync(admin, 25_000);
    // Lien « Accès formateur » : repris de Digiforma quand le formateur y est intervenant.
    const { fillTrainerLinks } = await import('@/lib/trainer-link');
    const links = await fillTrainerLinks(admin).catch(() => 0);
    if ((r.ok && r.changed) || links) {
      revalidatePath('/');
      revalidatePath('/sessions');
    }
    return { ran: true, changed: r.ok ? r.changed : 0 };
  } catch {
    // Jamais bloquant : l'erreur est visible dans Administration › Intégrations.
    return none;
  }
}

/**
 * Bouton « Mettre à jour depuis Digiforma » de la fiche session : relit tout
 * de suite les stagiaires Digiforma de cette session (clients particuliers
 * compris) et ajoute ceux qui manquent, sans attendre la synchronisation.
 */
export async function refreshSessionFromDigiforma(
  sessionId: string
): Promise<Result<{ added: number; found: number; particuliers: number; waiting: number }>> {
  if (!(await requireManager())) return FORBIDDEN;
  if (!process.env.DIGIFORMA_API_TOKEN) return { ok: false, error: 'Digiforma n’est pas connecté (clé à configurer dans Vercel).' };
  const supabase = await createClient();
  const [{ data: sess }, { data: mods }] = await Promise.all([
    supabase.from('sessions').select('id, start_at, end_at, digiforma_ref').eq('id', sessionId).maybeSingle(),
    supabase.from('digiforma_modules').select('key, df_session_id').eq('placed_session_id', sessionId),
  ]);
  if (!sess) return { ok: false, error: 'Session introuvable.' };
  // Sessions Digiforma liées : par les modules placés, sinon par l'identifiant saisi.
  const byDf = new Map<string, string[]>();
  for (const m of (mods as any[]) || []) byDf.set(m.df_session_id, [...(byDf.get(m.df_session_id) || []), m.key]);
  const ref = String((sess as any).digiforma_ref || '');
  if (!byDf.size && ref && !ref.includes(':')) byDf.set(ref, []);
  if (!byDf.size) return { ok: false, error: 'Cette session n’est reliée à aucune session Digiforma.' };

  const { digiformaSessionDetail, digiformaSessionModules } = await import('@/lib/digiforma');
  const { refreshPlacedSession } = await import('@/lib/digiforma-sync');
  const { isPlaceholder } = await import('@/lib/digiforma-people');
  const { data: placedRows } = await supabase.from('digiforma_modules').select('name, df_session_id').eq('placed_session_id', sessionId);
  const admin = createAdminClient();
  const people = new Map<string, any>();
  let added = 0;
  try {
    for (const dfId of byDf.keys()) {
      // Tout relu sur Digiforma : stagiaires (prospects compris), modules et qui suit quoi, places réservées par entreprise.
      const [detail, sm] = await Promise.all([digiformaSessionDetail(dfId), digiformaSessionModules(dfId)]);
      const names = ((placedRows as any[]) || []).filter((r) => r.df_session_id === dfId).map((r) => r.name);
      await refreshPlacedSession(admin, sess as any, sm, detail, names, (n) => (added += n));
      for (const t of detail.trainees) if (!isPlaceholder(t)) people.set(t.id, t);
    }
  } catch (e: any) {
    return { ok: false, error: `Digiforma : ${e?.message || 'lecture impossible'}` };
  }
  const found = [...people.values()];
  // Lien « Accès formateur » de l'intervenant, s'il manque.
  const { autoTrainerLink } = await import('@/lib/trainer-link');
  await autoTrainerLink(supabase, sessionId);
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return {
    ok: true,
    added,
    found: found.length,
    particuliers: found.filter((t) => t.particulier).length,
    waiting: found.filter((t) => t.status === 'en_attente').length,
  };
}

/**
 * Bouton « Modules de Digiforma » (fiche session) : remplace les modules de la
 * session par les vrais modules Digiforma (noms, jours, horaires), chaque
 * stagiaire inscrit à ceux qu'il suit sur Digiforma.
 */
export async function digiformaModulesForSession(sessionId: string): Promise<Result<{ count: number }>> {
  if (!(await requireManager())) return FORBIDDEN;
  if (!process.env.DIGIFORMA_API_TOKEN) return { ok: false, error: 'Digiforma n’est pas connecté (clé à configurer dans Vercel).' };
  const supabase = await createClient();
  const [{ data: sess }, { data: mods }] = await Promise.all([
    supabase.from('sessions').select('id, start_at, end_at, digiforma_ref').eq('id', sessionId).maybeSingle(),
    supabase.from('digiforma_modules').select('df_session_id').eq('placed_session_id', sessionId),
  ]);
  if (!sess) return { ok: false, error: 'Session introuvable.' };
  const dfIds = new Set(((mods as any[]) || []).map((m) => String(m.df_session_id)));
  const ref = String((sess as any).digiforma_ref || '');
  if (ref) dfIds.add(ref.split(':')[0]);
  if (!dfIds.size) return { ok: false, error: 'Cette session n’est reliée à aucune session Digiforma.' };
  const { digiformaSessionDetail, digiformaSessionModules, toWallClock, followsModule, withAttendance } = await import('@/lib/digiforma');
  const { writeSessionModules } = await import('@/lib/digiforma-place');
  const { presentOn } = await import('@/lib/digiforma-sync');
  const a = String((sess as any).start_at).slice(0, 10);
  const b = String((sess as any).end_at).slice(0, 10);
  const blocks: { name: string; start_at: string; end_at: string; trainees: any[]; days?: any[] | null }[] = [];
  try {
    for (const id of dfIds) {
      const [sm, detail] = await Promise.all([digiformaSessionModules(id), digiformaSessionDetail(id)]);
      for (const m of sm.modules) {
        if (!m.name || m.start.slice(0, 10) > b || (m.end || m.start).slice(0, 10) < a) continue;
        const present = presentOn(detail, m.slotIds);
        blocks.push({
          name: m.name,
          start_at: toWallClock(m.start, m.startTime, '08:00'),
          end_at: toWallClock(m.end || m.start, m.endTime, '16:00'),
          trainees: detail.trainees.filter((t) => present(t.id) && followsModule(detail.subsOf, t.id, m.name)),
          days: (m.dayTimes && withAttendance(m.dayTimes, detail.bySlot)) || m.days || null,
        });
      }
    }
  } catch (e: any) {
    return { ok: false, error: `Digiforma : ${e?.message || 'lecture impossible'}` };
  }
  if (new Set(blocks.map((x) => x.name)).size < 2)
    return { ok: false, error: 'Digiforma n’a pas plusieurs modules nommés sur les dates de cette session (vérifie les noms des modules dans « Dates et prix »).' };
  const count = await writeSessionModules(supabase, sessionId, blocks, true);
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true, count };
}

/** Bouton « Diagnostic Digiforma » (fiche session) : ce que Digiforma renvoie pour la session, en texte. */
export async function digiformaDiagnostic(sessionId: string): Promise<Result<{ text: string }>> {
  if (!(await requireManager())) return FORBIDDEN;
  if (!process.env.DIGIFORMA_API_TOKEN) return { ok: false, error: 'Digiforma n’est pas connecté (clé à configurer dans Vercel).' };
  const supabase = await createClient();
  const [{ data: sess }, { data: mods }] = await Promise.all([
    supabase.from('sessions').select('id, title, start_at, end_at, digiforma_ref').eq('id', sessionId).maybeSingle(),
    supabase.from('digiforma_modules').select('df_session_id').eq('placed_session_id', sessionId),
  ]);
  if (!sess) return { ok: false, error: 'Session introuvable.' };
  const dfIds = new Set(((mods as any[]) || []).map((m) => String(m.df_session_id)));
  const ref = String((sess as any).digiforma_ref || '');
  if (ref) dfIds.add(ref.split(':')[0]);
  const lines: string[] = [`Plateforme : ${(sess as any).title} · ${String((sess as any).start_at).slice(0, 16)} → ${String((sess as any).end_at).slice(0, 16)} · réf ${ref || '(aucune)'}`];
  const [{ data: sm }, { data: res }, { data: st }, { data: lastSync }] = await Promise.all([
    supabase.from('session_modules').select('name, start_day, end_day, duration_hours').eq('session_id', sessionId).order('position'),
    supabase.from('session_reservations').select('company, seats, status, note').eq('session_id', sessionId),
    supabase.from('session_trainees').select('status, trainees(full_name, company)').eq('session_id', sessionId),
    supabase.from('app_settings').select('digiforma_last_sync, digiforma_last_sync_status, digiforma_last_sync_log').eq('id', true).maybeSingle(),
  ]);
  lines.push(`Modules plateforme : ${((sm as any[]) || []).map((m) => `${m.name} ${m.start_day}→${m.end_day} ${m.duration_hours ?? '?'}h`).join(' ; ') || '(aucun)'}`);
  {
    const { data: stm } = await supabase.from('session_trainee_modules').select('module_id, trainees(full_name), session_modules(name)').eq('session_id', sessionId);
    lines.push(`Modules suivis (lignes) : ${((stm as any[]) || []).map((l) => `${(Array.isArray(l.trainees) ? l.trainees[0] : l.trainees)?.full_name} → ${(Array.isArray(l.session_modules) ? l.session_modules[0] : l.session_modules)?.name}`).join(' ; ') || '(aucune : chacun suit tous les modules)'}`);
  }
  lines.push(`Réservations : ${((res as any[]) || []).map((r) => `${r.company} ${r.seats} ${r.status || ''}${r.note ? ' (synchro)' : ''}`).join(' ; ') || '(aucune)'}`);
  lines.push(`Stagiaires plateforme : ${((st as any[]) || []).map((l) => { const t = Array.isArray(l.trainees) ? l.trainees[0] : l.trainees; return `${t?.full_name} [${l.status}${t?.company ? ` · ${t.company}` : ''}]`; }).join(' ; ')}`);
  lines.push(`Dernière synchro : ${(lastSync as any)?.digiforma_last_sync || '?'} ${(lastSync as any)?.digiforma_last_sync_status || ''} · ${(lastSync as any)?.digiforma_last_sync_log || ''}`);
  if (!dfIds.size) {
    lines.push('Aucune session Digiforma reliée à cette session.');
    return { ok: true, text: lines.join('\n') };
  }
  const { digiformaDebugSession } = await import('@/lib/digiforma');
  for (const id of dfIds) {
    const { data: rows } = await supabase.from('digiforma_modules').select('key, name, start_at, end_at, placed_session_id, trainees, df_days').eq('df_session_id', id);
    lines.push(`\nModules Digiforma enregistrés (${id}) : ${((rows as any[]) || []).map((r) => `${r.name} ${String(r.start_at).slice(0, 10)}→${String(r.end_at).slice(0, 10)} ${((r.trainees as any[]) || []).length} stag. ${r.placed_session_id === sessionId ? '[cette session]' : r.placed_session_id ? '[autre session]' : '[à placer]'}`).join(' ; ') || '(aucun)'}`);
    try {
      const { digiformaInstructorDebug } = await import('@/lib/digiforma');
      const { data: tr } = await supabase.from('sessions').select('trainers(full_name, email)').eq('id', sessionId).maybeSingle();
      const t = Array.isArray((tr as any)?.trainers) ? (tr as any).trainers[0] : (tr as any)?.trainers;
      try {
        const { digiformaSignDebug } = await import('@/lib/digiforma');
        lines.push(`\n— Émargements (bruts) —\n${await digiformaSignDebug(id, new Date().toISOString().slice(0, 10) <= String((sess as any).end_at).slice(0, 10) ? new Date().toISOString().slice(0, 10) : null)}`);
      } catch (e: any) {
        lines.push(`Émargements : ERREUR ${e?.message || e}`);
      }
      lines.push(`\n— Lien de l'intervenant —\nFormateur plateforme : ${t?.full_name || '(aucun)'} <${t?.email || '-'}>\n${await digiformaInstructorDebug(id)}`);
    } catch (e: any) {
      lines.push(`Lien intervenant : ERREUR ${e?.message || e}`);
    }
    try {
      lines.push(await digiformaDebugSession(id));
    } catch (e: any) {
      lines.push(`Diagnostic ${id} : ERREUR ${e?.message || e}`);
    }
  }
  return { ok: true, text: lines.join('\n') };
}

/**
 * Suivi Digiforma en direct (dossier) : relu si la dernière lecture date de
 * plus de 45 s. Renvoie le suivi, et si la case « C'est fait » vient d'être cochée.
 */
export async function liveDigiformaProgress(sessionId: string): Promise<Result<{ progress: any | null; checked: boolean }>> {
  const profile = await getCurrentProfile();
  if (!profile) return FORBIDDEN;
  const { staffOf } = await import('@/lib/session-staff');
  if (!(await requireManager()) && !(await staffOf(sessionId))) return FORBIDDEN;
  if (!process.env.DIGIFORMA_API_TOKEN) return { ok: false, error: 'Digiforma n’est pas connecté.' };
  const { refreshDigiformaProgress } = await import('@/lib/digiforma-progress');
  // Écriture par le serveur (la table n'a pas de droit d'écriture pour les comptes).
  const r = await refreshDigiformaProgress(createAdminClient() as any, { ids: [sessionId], maxAgeMs: 45_000 });
  if (r.error) return { ok: false, error: r.error };
  if (r.checked) revalidatePath(`/sessions/${sessionId}`);
  return { ok: true, progress: r.data?.[sessionId] || null, checked: Boolean(r.checked) };
}

/** Planning ouvert : sessions en cours relues (au plus toutes les 3 min chacune). */
export async function livePlanningProgress(ids: string[]): Promise<{ updated: number }> {
  const profile = await getCurrentProfile();
  if (!profile || !process.env.DIGIFORMA_API_TOKEN) return { updated: 0 };
  const list = [...new Set(ids)].filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 30);
  if (!list.length) return { updated: 0 };
  const { refreshDigiformaProgress } = await import('@/lib/digiforma-progress');
  const r = await refreshDigiformaProgress(createAdminClient() as any, { ids: list, maxAgeMs: 180_000, deadline: Date.now() + 20_000 });
  return { updated: r.updated };
}

/** Intégrations › « Analyser » : ce que l'API Digiforma permet de suivre (émargements, satisfaction). */
export async function digiformaProgressCheck(): Promise<Result<{ text: string }>> {
  const profile = await getCurrentProfile();
  if (profile?.role !== 'admin') return FORBIDDEN;
  if (!process.env.DIGIFORMA_API_TOKEN) return { ok: false, error: 'Digiforma n’est pas connecté (clé à configurer dans Vercel).' };
  try {
    const { digiformaProgressReport } = await import('@/lib/digiforma');
    return { ok: true, text: await digiformaProgressReport() };
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Analyse impossible.' };
  }
}
