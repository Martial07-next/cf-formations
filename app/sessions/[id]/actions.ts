'use server';

import { createClient, getCurrentProfile } from '@/lib/supabase/server';
import { canManage, canEditStartTimes } from '@/lib/roles';
import { effectiveDayTime } from '@/lib/week';
import { revalidatePath } from 'next/cache';
import { requireManager, FORBIDDEN } from '@/lib/auth';
import { traineesLockError } from '@/lib/session-lock';
import { parseSessionForm, findSessionConflict } from '@/lib/session-form';
import { findTraineeConflict, findOrCreateTrainee, resolveTraineesBulk, findTraineeConflictsBulk, sessionLinks, upsertSessionLinks } from '@/lib/trainee-conflict';

import { graftOnCatalogHours } from '@/lib/graft';
import { readDfLinks, DF_NONE, type DfLink } from '@/lib/digiforma-links';

export type ActionResult = { ok: true; notice?: string } | { ok: false; error: string };

/**
 * Formateur habilité pour la formation de la session (fiche du catalogue,
 * retrouvée aussi par le titre) ; sans liste d'habilitation, tout formateur convient.
 */
async function notQualified(supabase: Awaited<ReturnType<typeof createClient>>, sessionId: string, trainerId: string): Promise<string | null> {
  const { data: s } = await supabase.from('sessions').select('template_id, title').eq('id', sessionId).maybeSingle();
  if (!s) return null;
  let templateId = (s as any).template_id as string | null;
  if (!templateId) {
    const { data: same } = await supabase.from('templates').select('id').eq('title', (s as any).title).limit(1);
    templateId = same?.[0]?.id ?? null;
  }
  if (!templateId) return null;
  const { data: rows } = await supabase.from('template_trainers').select('trainer_id').eq('template_id', templateId);
  const ids = (rows || []).map((r: any) => r.trainer_id);
  return ids.length && !ids.includes(trainerId) ? "Ce formateur n'est pas habilité pour cette formation." : null;
}

export async function updateSessionDetails(sessionId: string, formData: FormData): Promise<ActionResult> {
  // Seuls le bureau administratif et l'administrateur modifient une session.
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  // INTRA choisi : lieu extérieur créé, retiré si la modification est refusée.
  const { intraRoomFrom } = await import('@/lib/session-form');
  const intra = await intraRoomFrom(supabase, formData);
  if (!intra.ok) return intra;
  const res = await updateSessionDetailsInner(sessionId, formData, supabase);
  if (!res.ok && intra.roomId) await supabase.from('rooms').delete().eq('id', intra.roomId);
  return res;
}

async function updateSessionDetailsInner(sessionId: string, formData: FormData, supabase: Awaited<ReturnType<typeof createClient>>): Promise<ActionResult> {
  const parsed = parseSessionForm(formData);
  if (!parsed.ok) return parsed;

  // Nouveau formateur : il doit être habilité pour la formation.
  if (parsed.value.trainer_id) {
    const { data: cur } = await supabase.from('sessions').select('trainer_id').eq('id', sessionId).maybeSingle();
    if (cur?.trainer_id !== parsed.value.trainer_id) {
      const nq = await notQualified(supabase, sessionId, parsed.value.trainer_id);
      if (nq) return { ok: false, error: nq };
    }
  }
  const conflict = await findSessionConflict(supabase, parsed.value, sessionId);
  if (conflict) return { ok: false, error: conflict };

  // template_id n'est pas modifiable depuis la fiche : on ne l'écrase pas.
  const { template_id: _ignored, ...fields } = parsed.value;
  const { data: before } = await supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).maybeSingle();
  const { error } = await supabase.from('sessions').update(fields).eq('id', sessionId);
  if (error) return { ok: false, error: error.message };
  // Dates changées à la main : les fériés de la nouvelle période sont pris en compte (pas de décalage auto).
  if (before && (String(before.start_at).slice(0, 10) !== String(fields.start_at).slice(0, 10) || String(before.end_at).slice(0, 10) !== String(fields.end_at).slice(0, 10))) {
    try {
      const { createAdminClient } = await import('@/lib/supabase/admin');
      const { markHolidaysAccounted } = await import('@/lib/holiday-shifts');
      await markHolidaysAccounted(createAdminClient(), sessionId);
    } catch {
      /* migration 48 absente */
    }
  }
  // Formateur reconnu parmi les intervenants Digiforma : lien « Accès formateur » ajouté s'il manque.
  if (fields.trainer_id) {
    const { autoTrainerLink } = await import('@/lib/trainer-link');
    await autoTrainerLink(supabase, sessionId);
  }

  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  revalidatePath('/sessions');
  return { ok: true };
}

export async function addTraineeToSession(
  sessionId: string,
  traineeId: string,
  status: 'validee' | 'en_attente',
  cursus: 'initial' | 'recyclage' | null = null
): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  if (!traineeId) return { ok: false, error: 'Choisis un stagiaire.' };
  const supabase = await createClient();

  if (status === 'validee') {
    const { data: session } = await supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).single();
    if (session) {
      const conflict = await findTraineeConflict(supabase, traineeId, session.start_at, session.end_at, sessionId);
      if (conflict) {
        return { ok: false, error: `Conflit : ce stagiaire est déjà validé sur "${conflict.title}" sur ce créneau.` };
      }
    }
  }

  const { error } = await supabase
    .from('session_trainees')
    .insert({ session_id: sessionId, trainee_id: traineeId, status, ...(cursus === 'initial' || cursus === 'recyclage' ? { cursus } : {}) });
  if (error) {
    if (error.code === '23505') return { ok: false, error: 'Ce stagiaire est déjà inscrit à cette session.' };
    return { ok: false, error: error.message };
  }
  // Session de parcours plus longue que le catalogue : la personne greffée suit les heures du catalogue.
  const notice = await graftOnCatalogHours(supabase, sessionId, [traineeId]).catch(() => null);
  revalidatePath(`/sessions/${sessionId}`);
  return notice ? { ok: true, notice } : { ok: true };
}

export async function removeTraineeFromSession(sessionId: string, traineeId: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  const supabase = await createClient();
  const { error } = await supabase
    .from('session_trainees')
    .delete()
    .eq('session_id', sessionId)
    .eq('trainee_id', traineeId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/sessions/${sessionId}`);
  return { ok: true };
}

export async function setTraineeStatus(
  sessionId: string,
  traineeId: string,
  status: 'validee' | 'en_attente'
): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  const supabase = await createClient();

  if (status === 'validee') {
    const { data: session } = await supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).single();
    if (session) {
      const conflict = await findTraineeConflict(supabase, traineeId, session.start_at, session.end_at, sessionId);
      if (conflict) {
        return { ok: false, error: `Conflit : ce stagiaire est déjà validé sur "${conflict.title}" sur ce créneau.` };
      }
    }
  }

  const { error } = await supabase
    .from('session_trainees')
    .update({ status })
    .eq('session_id', sessionId)
    .eq('trainee_id', traineeId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/sessions/${sessionId}`);
  return { ok: true };
}


/**
 * Horaires par jour : 'all' (début et fin) pour le bureau / l'admin, le
 * référent cadre et le formateur de la session ; null sinon.
 */
async function timeRights(sessionId: string): Promise<'all' | 'start' | null> {
  const profile = await getCurrentProfile();
  if (!profile) return null;
  if (canManage(profile.role)) return 'all';
  if (profile.trainer_id) {
    const supabase = await createClient();
    const { data } = await supabase.from('sessions').select('trainer_id').eq('id', sessionId).maybeSingle();
    if (data?.trainer_id === profile.trainer_id) return 'all';
  }
  // Référent cadre : début et fin, comme le formateur.
  return canEditStartTimes(profile.role) ? 'all' : null;
}

export async function setSessionDayTime(
  sessionId: string,
  day: string,
  startTime: string,
  endTime: string
): Promise<ActionResult> {
  const rights = await timeRights(sessionId);
  if (!rights) return FORBIDDEN;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: 'Jour invalide.' };

  const supabase = await createClient();
  if (rights === 'start') {
    // Heure de fin inchangée : on reprend l'horaire actuel de ce jour.
    const [{ data: s }, { data: o }] = await Promise.all([
      supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).maybeSingle(),
      supabase.from('session_days').select('day, start_time, end_time').eq('session_id', sessionId).eq('day', day),
    ]);
    if (!s) return { ok: false, error: 'Session introuvable.' };
    endTime = effectiveDayTime(day, s.start_at, s.end_at, (o as any) || []).end;
  }
  if (!startTime || !endTime) return { ok: false, error: 'Heure de début et de fin requises.' };
  if (endTime <= startTime) return { ok: false, error: "L'heure de fin doit être après l'heure de début." };

  // Nouvel horaire du jour : pas de chevauchement avec une autre session de la salle (ou du formateur).
  const [{ data: cur }, { data: days }] = await Promise.all([
    supabase.from('sessions').select('room_id, trainer_id, start_at, end_at').eq('id', sessionId).maybeSingle(),
    supabase.from('session_days').select('day, start_time, end_time').eq('session_id', sessionId),
  ]);
  if (cur) {
    const overrides = [...((days as any[]) || []).filter((d) => d.day !== day), { day, start_time: startTime, end_time: endTime }];
    const clash = await findSessionConflict(supabase, cur as any, sessionId, overrides);
    if (clash) return { ok: false, error: clash };
  }

  const { error } = await supabase
    .from('session_days')
    .upsert(
      { session_id: sessionId, day, start_time: startTime, end_time: endTime },
      { onConflict: 'session_id,day' }
    );
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

export async function resetSessionDayTime(sessionId: string, day: string): Promise<ActionResult> {
  if (!(await timeRights(sessionId))) return FORBIDDEN;
  const supabase = await createClient();
  const { error } = await supabase.from('session_days').delete().eq('session_id', sessionId).eq('day', day);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

export type CsvImportResult =
  | { ok: true; added: number; updated: number; already?: number; skipped: number; duplicates?: number; errors: string[] }
  | { ok: false; error: string };

/**
 * Importe un fichier de stagiaires (Excel .xlsx ou CSV) et les inscrit à cette session.
 * Colonnes : NOM, PRENOM, ENTREPRISE, EMAIL (+ STATUT facultatif : « validé » /
 * « en attente », défaut en attente). Doublons du fichier retirés ; un
 * stagiaire déjà connu est réutilisé (et complété), jamais recréé.
 */
export async function importTraineesCsv(sessionId: string, formData: FormData): Promise<CsvImportResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: 'Choisis un fichier Excel (.xlsx) ou CSV.' };

  let parsed;
  try {
    const { parseTraineeFile } = await import('@/lib/trainee-file');
    parsed = await parseTraineeFile(file);
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Fichier illisible.' };
  }
  if (!parsed.rows.length) return { ok: false, error: parsed.errors[0] || 'Aucun stagiaire trouvé dans le fichier.' };

  const supabase = await createClient();
  const { data: sessionRow } = await supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).single();
  let added = 0;
  let updated = 0;
  let already = 0;
  const errors = [...parsed.errors];

  let results;
  try {
    results = await resolveTraineesBulk(supabase, parsed.rows);
  } catch (e: any) {
    return { ok: false, error: e?.message || 'Import impossible.' };
  }
  const existingLinks = await sessionLinks(supabase, sessionId);
  const label = (i: number) => [parsed.rows[i].name.first_name, parsed.rows[i].name.last_name].filter(Boolean).join(' ');

  const toLink: { id: string; i: number; status: 'validee' | 'en_attente' }[] = [];
  parsed.rows.forEach((row, i) => {
    const trainee = results[i];
    if (!trainee) {
      errors.push(`Ligne ${row.line} (${label(i)}) : création impossible.`);
      return;
    }
    if (!trainee.created) updated++;
    // Déjà inscrit : réimporter ne change rien (sauf si le fichier indique « validé »).
    const link = existingLinks.get(trainee.id);
    if ((link && (link === 'validee' || row.status !== 'validee')) || toLink.some((x) => x.id === trainee.id)) {
      already++;
      return;
    }
    toLink.push({ id: trainee.id, i, status: row.status || 'en_attente' });
  });

  const wantValid = toLink.filter((x) => x.status === 'validee').map((x) => x.id);
  const conflicts =
    wantValid.length && sessionRow
      ? await findTraineeConflictsBulk(supabase, wantValid, sessionRow.start_at, sessionRow.end_at, sessionId)
      : new Map<string, { sessionId: string; title: string }>();
  for (const x of toLink) {
    const conflict = x.status === 'validee' ? conflicts.get(x.id) : undefined;
    if (conflict) {
      x.status = 'en_attente';
      errors.push(`Ligne ${parsed.rows[x.i].line} (${label(x.i)}) : déjà validé sur « ${conflict.title} » sur ce créneau, mis en attente.`);
    }
  }
  const failed = await upsertSessionLinks(supabase, sessionId, toLink.map((x) => ({ trainee_id: x.id, status: x.status })));
  for (const x of toLink) {
    const msg = failed.get(x.id);
    if (msg) errors.push(`Ligne ${parsed.rows[x.i].line} (${label(x.i)}) : ${msg}`);
    else added++;
  }

  revalidatePath(`/sessions/${sessionId}`);
  const skipped = parsed.errors.filter((e) => e.includes('ignorée')).length;
  return { ok: true, added, updated, already, skipped, duplicates: parsed.duplicates, errors };
}

export async function saveDigiformaRef(sessionId: string, digiformaRef: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { error } = await supabase
    .from('sessions')
    .update({ digiforma_ref: digiformaRef.trim() || null })
    .eq('id', sessionId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/sessions/${sessionId}`);
  return { ok: true };
}

export type DigiformaImportResult =
  | { ok: true; imported: number; heldBack: number }
  | { ok: false; error: string };

/**
 * Récupère les stagiaires d'une session Digiforma (via son id/référence) et les
 * inscrit directement dans cette session : pas de ressaisie manuelle.
 * Un stagiaire Digiforma est considéré confirmé, donc inscrit en statut "validée".
 */
export async function importFromDigiforma(sessionId: string, digiformaRef: string): Promise<DigiformaImportResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  if (!digiformaRef.trim()) return { ok: false, error: 'Renseigne la référence/l\'id de session Digiforma.' };

  const { digiformaSessionDetail } = await import('@/lib/digiforma');
  let trainees;
  try {
    // Stagiaires de la session, clients particuliers compris, avec leur statut d'inscription.
    trainees = (await digiformaSessionDetail(digiformaRef.trim())).trainees;
  } catch (e: any) {
    return { ok: false, error: `Digiforma : ${e.message}` };
  }

  if (trainees.length === 0) {
    return { ok: false, error: 'Aucun stagiaire trouvé pour cette référence chez Digiforma.' };
  }

  const supabase = await createClient();
  const { data: sessionRow } = await supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).single();
  let imported = 0;
  let heldBack = 0;

  for (const t of trainees) {
    const trainee = await findOrCreateTrainee(supabase, { first_name: t.firstName, last_name: t.lastName }, t.email);
    if (!trainee) continue;
    const traineeId = trainee.id;

    let status: 'validee' | 'en_attente' = t.status === 'en_attente' ? 'en_attente' : 'validee';
    if (sessionRow && traineeId && status === 'validee') {
      const conflict = await findTraineeConflict(supabase, traineeId, sessionRow.start_at, sessionRow.end_at, sessionId);
      if (conflict) {
        status = 'en_attente';
        heldBack++;
      }
    }

    const { error: linkError } = await supabase
      .from('session_trainees')
      .upsert({ session_id: sessionId, trainee_id: traineeId, status }, { onConflict: 'session_id,trainee_id' });
    if (!linkError) imported++;
  }

  await supabase.from('sessions').update({ digiforma_ref: digiformaRef.trim() }).eq('id', sessionId);
  revalidatePath(`/sessions/${sessionId}`);
  return { ok: true, imported, heldBack };
}

// ------------------------------------------------------------
// Modules d'une session (ex. MA1, MA2, MA3) et modules suivis par stagiaire
// ------------------------------------------------------------

function refreshSession(sessionId: string) {
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
}

/** Choisit les modules suivis par un stagiaire. Tous (ou aucun) = session complète. */
export async function setTraineeModules(sessionId: string, traineeId: string, moduleIds: string[]): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Modules suivis : modifiables par le bureau même session commencée (la liste des stagiaires, elle, reste figée).
  const supabase = await createClient();
  const { data: all } = await supabase.from('session_modules').select('id').eq('session_id', sessionId);
  const allIds = (all || []).map((m: any) => m.id as string);
  const chosen = [...new Set(moduleIds)].filter((id) => allIds.includes(id));
  if (allIds.length && chosen.length === 0) return { ok: false, error: 'Un stagiaire doit suivre au moins un module.' };

  const { error: delError } = await supabase
    .from('session_trainee_modules')
    .delete()
    .eq('session_id', sessionId)
    .eq('trainee_id', traineeId);
  if (delError) return { ok: false, error: delError.message };

  // Tous les modules = session complète : aucune ligne à enregistrer.
  if (chosen.length && chosen.length < allIds.length) {
    const { error } = await supabase
      .from('session_trainee_modules')
      .insert(chosen.map((module_id) => ({ session_id: sessionId, trainee_id: traineeId, module_id })));
    if (error) return { ok: false, error: error.message };
  }
  refreshSession(sessionId);
  return { ok: true };
}

function readModule(formData: FormData) {
  const get = (k: string) => String(formData.get(k) ?? '').trim();
  const h = Number.parseInt(get('duration_h') || '0', 10) || 0;
  const m = Number.parseInt(get('duration_min') || '0', 10) || 0;
  return {
    name: get('name').slice(0, 80),
    start_day: get('start_day'),
    end_day: get('end_day') || get('start_day'),
    duration_hours: h || m ? h + m / 60 : null,
  };
}

function validModule(m: ReturnType<typeof readModule>) {
  if (!m.name) return 'Indique le nom du module.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(m.start_day) || !/^\d{4}-\d{2}-\d{2}$/.test(m.end_day)) return 'Jours invalides.';
  if (m.end_day < m.start_day) return 'Le jour de fin doit être après le jour de début.';
  return null;
}

export async function addSessionModule(sessionId: string, formData: FormData): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const m = readModule(formData);
  const invalid = validModule(m);
  if (invalid) return { ok: false, error: invalid };
  const supabase = await createClient();
  const { count } = await supabase.from('session_modules').select('id', { count: 'exact', head: true }).eq('session_id', sessionId);
  const { error } = await supabase.from('session_modules').insert({ ...m, session_id: sessionId, position: count ?? 0 });
  if (error) return { ok: false, error: error.message };
  refreshSession(sessionId);
  return { ok: true };
}

export async function updateSessionModule(sessionId: string, moduleId: string, formData: FormData): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const m = readModule(formData);
  const invalid = validModule(m);
  if (invalid) return { ok: false, error: invalid };
  const supabase = await createClient();
  const { error } = await supabase.from('session_modules').update(m).eq('id', moduleId).eq('session_id', sessionId);
  if (error) return { ok: false, error: error.message };
  refreshSession(sessionId);
  return { ok: true };
}

export async function deleteSessionModule(sessionId: string, moduleId: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { error } = await supabase.from('session_modules').delete().eq('id', moduleId).eq('session_id', sessionId);
  if (error) return { ok: false, error: error.message };
  refreshSession(sessionId);
  return { ok: true };
}

/** Découpe rapide : un module par jour ouvré (« Lun. 16/11 », « Mar. 17/11 »…). */
export async function splitSessionByDay(sessionId: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { data: session } = await supabase.from('sessions').select('start_at, end_at').eq('id', sessionId).maybeSingle();
  if (!session) return { ok: false, error: 'Session introuvable.' };
  const { count } = await supabase.from('session_modules').select('id', { count: 'exact', head: true }).eq('session_id', sessionId);
  if (count) return { ok: false, error: 'Cette session a déjà des modules.' };
  const { weekdaysBetween, dayModuleName } = await import('@/lib/week');
  const days = weekdaysBetween(session.start_at, session.end_at);
  if (days.length < 2) return { ok: false, error: 'La session ne dure qu’une journée.' };
  const { error } = await supabase
    .from('session_modules')
    .insert(days.map((day, position) => ({ session_id: sessionId, position, name: dayModuleName(day), start_day: day, end_day: day })));
  if (error) return { ok: false, error: error.message };
  refreshSession(sessionId);
  return { ok: true };
}

/**
 * Formateur remplaçant sur certains jours (ex. jours 3 et 4). `trainerId`
 * vide ou égal au formateur principal : les jours reviennent au principal.
 * Vérifie les congés, la période d'intervention d'un externe et les autres
 * sessions du remplaçant ces jours-là.
 */
export async function setDayTrainers(sessionId: string, days: string[], trainerId: string | null, note?: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { data: s } = await supabase.from('sessions').select('id, title, trainer_id, start_at, end_at').eq('id', sessionId).maybeSingle();
  if (!s) return { ok: false, error: 'Session introuvable.' };
  const { weekdaysBetween } = await import('@/lib/week');
  const sessionDays = weekdaysBetween(s.start_at, s.end_at);
  const list = [...new Set(days)].filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && sessionDays.includes(d)).sort();
  if (!list.length) return { ok: false, error: 'Choisis au moins un jour de la session.' };
  const fr = (d: string) => d.split('-').reverse().join('/');
  const missing = (msg: string) =>
    /session_day_trainers|schema cache|does not exist/i.test(msg) ? 'Exécute d’abord la migration 19 (supabase/migration_phase19.sql) dans Supabase.' : msg;

  // Retour au formateur principal.
  if (!trainerId || trainerId === s.trainer_id) {
    const { error } = await supabase.from('session_day_trainers').delete().eq('session_id', sessionId).in('day', list);
    if (error) return { ok: false, error: missing(error.message) };
    revalidatePath(`/sessions/${sessionId}`);
    revalidatePath('/');
    return { ok: true };
  }

  const { data: tr } = await supabase.from('trainers').select('*').eq('id', trainerId).maybeSingle();
  if (!tr) return { ok: false, error: 'Formateur introuvable.' };
  const nq = await notQualified(supabase, sessionId, trainerId);
  if (nq) return { ok: false, error: `${tr.full_name} n'est pas habilité pour cette formation.` };
  const { outsideMission, missionText } = await import('@/lib/external');
  const outside = list.filter((d) => outsideMission(tr as any, d, d));
  if (outside.length) return { ok: false, error: `${tr.full_name} (externe) intervient ${missionText(tr as any)} : pas le ${outside.map(fr).join(', ')}.` };

  // Congés / absences du remplaçant.
  const { data: off } = await supabase
    .from('trainer_absences')
    .select('start_date, end_date, kind')
    .eq('trainer_id', trainerId)
    .lte('start_date', list[list.length - 1])
    .gte('end_date', list[0]);
  const absentDays = list.filter((d) => (off || []).some((a: any) => d >= a.start_date && d <= a.end_date));
  if (absentDays.length) return { ok: false, error: `${tr.full_name} est absent ou en congé le ${absentDays.map(fr).join(', ')}.` };

  // Autres sessions du remplaçant ces jours-là.
  const { data: others } = await supabase
    .from('sessions')
    .select('id, title, trainer_id, start_at, end_at')
    .neq('id', sessionId)
    .lt('start_at', `${list[list.length - 1]}T23:59:59`)
    .gt('end_at', `${list[0]}T00:00:00`);
  const { loadDayTrainers, trainerOn } = await import('@/lib/day-trainers');
  const map = await loadDayTrainers(supabase, (others || []).map((o: any) => o.id));
  for (const o of (others || []) as any[]) {
    const oDays = weekdaysBetween(o.start_at, o.end_at);
    const clash = list.find((d) => (oDays.length ? oDays : [o.start_at.slice(0, 10)]).includes(d) && trainerOn(map, o, d) === trainerId);
    if (clash) return { ok: false, error: `${tr.full_name} anime déjà « ${o.title} » le ${fr(clash)}.` };
  }

  const { error } = await supabase.from('session_day_trainers').upsert(
    list.map((day) => ({ session_id: sessionId, day, trainer_id: trainerId, note: String(note || '').trim().slice(0, 200) || null })),
    { onConflict: 'session_id,day' }
  );
  if (error) return { ok: false, error: missing(error.message) };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

/**
 * Certificateur externe sur certains jours : un organisme/une personne extérieure
 * évalue les stagiaires, le formateur est libre ces jours-là (aucun conflit).
 * N'apparaît sur aucun document : seul le formateur principal y figure.
 */
export async function setDayExternal(sessionId: string, days: string[], name: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const label = String(name || '').trim().slice(0, 120);
  if (!label) return { ok: false, error: 'Indique le nom du certificateur externe.' };
  const supabase = await createClient();
  const { data: s } = await supabase.from('sessions').select('id, start_at, end_at').eq('id', sessionId).maybeSingle();
  if (!s) return { ok: false, error: 'Session introuvable.' };
  const { weekdaysBetween } = await import('@/lib/week');
  const sessionDays = weekdaysBetween(s.start_at, s.end_at);
  const list = [...new Set(days)].filter((d) => sessionDays.includes(d)).sort();
  if (!list.length) return { ok: false, error: 'Choisis au moins un jour de la session.' };
  const { error } = await supabase.from('session_day_trainers').upsert(
    list.map((day) => ({ session_id: sessionId, day, trainer_id: null, external_name: label, note: null })),
    { onConflict: 'session_id,day' }
  );
  if (error) {
    const m = /external_name|null value|not-null|schema cache|does not exist/i.test(error.message)
      ? 'Exécute d’abord la migration 78 (supabase/migration_phase78.sql) dans Supabase.'
      : error.message;
    return { ok: false, error: m };
  }
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

const reservationError = (msg: string) =>
  /session_reservations|schema cache|does not exist/i.test(msg) ? 'Exécute d’abord la migration 20 (supabase/migration_phase20.sql) dans Supabase.' : msg;

/** Places réservées pour une entreprise, sans les noms des stagiaires. */
export async function addReservation(sessionId: string, formData: FormData): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  const company = String(formData.get('company') || '').trim().slice(0, 120);
  const seats = Number.parseInt(String(formData.get('seats') || ''), 10);
  const note = String(formData.get('note') || '').trim().slice(0, 200) || null;
  const pending = formData.get('status') === 'en_attente';
  if (!company) return { ok: false, error: 'Indique l’entreprise.' };
  if (!(seats > 0 && seats <= 200)) return { ok: false, error: 'Nombre de places invalide.' };
  const supabase = await createClient();
  // Même entreprise déjà réservée : on ajoute les places à la réservation existante.
  // (Places en attente et places validées restent séparées.)
  const first = await supabase.from('session_reservations').select('id, seats, company, status').eq('session_id', sessionId);
  let existing: any[] | null = first.data;
  if (first.error) {
    if (pending) return { ok: false, error: 'Exécute d’abord la migration 50 (supabase/migration_phase50.sql) dans Supabase.' };
    existing = (await supabase.from('session_reservations').select('id, seats, company').eq('session_id', sessionId)).data;
  }
  const same = (existing || []).find((r: any) => r.company.trim().toLowerCase() === company.toLowerCase() && (r.status === 'en_attente') === pending);
  const { error } = same
    ? await supabase.from('session_reservations').update({ seats: Math.min(200, same.seats + seats), ...(note ? { note } : {}) }).eq('id', same.id)
    : await supabase.from('session_reservations').insert({ session_id: sessionId, company, seats, note, ...(pending ? { status: 'en_attente' } : {}) });
  if (error) return { ok: false, error: reservationError(error.message) };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

export async function updateReservationSeats(sessionId: string, id: string, seats: number): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  const supabase = await createClient();
  const { error } =
    seats > 0
      ? await supabase.from('session_reservations').update({ seats: Math.min(200, Math.floor(seats)) }).eq('id', id).eq('session_id', sessionId)
      : await supabase.from('session_reservations').delete().eq('id', id).eq('session_id', sessionId);
  if (error) return { ok: false, error: reservationError(error.message) };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

/** Places d'entreprise confirmées (validées) ou remises en attente. */
export async function setReservationStatus(sessionId: string, id: string, status: 'validee' | 'en_attente'): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  if (status !== 'validee' && status !== 'en_attente') return { ok: false, error: 'Statut inconnu.' };
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  const supabase = await createClient();
  const { data: rows, error: readError } = await supabase.from('session_reservations').select('id, company, seats, status').eq('session_id', sessionId);
  if (readError) return { ok: false, error: 'Exécute d’abord la migration 50 (supabase/migration_phase50.sql) dans Supabase.' };
  const row = (rows || []).find((r: any) => r.id === id) as any;
  if (!row) return { ok: false, error: 'Réservation introuvable.' };
  // Même entreprise déjà dans l'autre état : les places sont regroupées.
  const twin = (rows || []).find((r: any) => r.id !== id && r.company.trim().toLowerCase() === row.company.trim().toLowerCase() && r.status === status) as any;
  const { error } = twin
    ? await supabase.from('session_reservations').update({ seats: Math.min(200, twin.seats + row.seats) }).eq('id', twin.id)
    : await supabase.from('session_reservations').update({ status }).eq('id', id);
  if (!error && twin) await supabase.from('session_reservations').delete().eq('id', id);
  if (error) return { ok: false, error: reservationError(error.message) };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

/** Initial / recyclage d'un ou plusieurs stagiaires de la session (vide = non précisé). */
export async function setTraineeCursus(sessionId: string, traineeIds: string[], cursus: 'initial' | 'recyclage' | null): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  // Session commencée : liste des stagiaires figée (sauf administrateur).
  const locked = await traineesLockError(sessionId);
  if (locked) return { ok: false, error: locked };
  if (cursus && cursus !== 'initial' && cursus !== 'recyclage') return { ok: false, error: 'Valeur inconnue.' };
  if (!traineeIds.length) return { ok: true };
  const supabase = await createClient();
  const { error } = await supabase.from('session_trainees').update({ cursus }).eq('session_id', sessionId).in('trainee_id', traineeIds);
  if (error) return { ok: false, error: 'Exécute d’abord la migration 29 (supabase/migration_phase29.sql) dans Supabase.' };
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/');
  return { ok: true };
}

/** Lien Digiforma des autres documents à remplir (vide = retiré). */
const httpUrl = (raw: string) => {
  const url = String(raw || '').trim().slice(0, 1000);
  try {
    return ['https:', 'http:'].includes(new URL(url).protocol) ? url : null;
  } catch {
    return null;
  }
};

/** Lien Digiforma unique (assistant de création, ancien format) : remplace le premier lien. */
export async function setDigiformaDocsUrl(sessionId: string, raw: string): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const url = String(raw || '').trim().slice(0, 1000);
  if (url && !httpUrl(url)) return { ok: false, error: 'Colle un lien complet (qui commence par https://).' };
  const supabase = await createClient();
  const { data: cur, error: readError } = await supabase.from('sessions').select('digiforma_docs_url, digiforma_links').eq('id', sessionId).maybeSingle();
  if (!readError) {
    const links = readDfLinks(cur as any);
    const next: DfLink[] = url
      ? links.length ? [{ ...links[0], url }, ...links.slice(1)] : [{ id: 'main', label: 'Session Digiforma', url, audience: 'all' }]
      : links.slice(1);
    return setDigiformaLinks(sessionId, next);
  }
  const { error } = await supabase.from('sessions').update({ digiforma_docs_url: url || null }).eq('id', sessionId);
  if (error) return { ok: false, error: 'Exécute d’abord la migration 36 (supabase/migration_phase36.sql) dans Supabase.' };
  revalidatePath(`/sessions/${sessionId}`);
  return { ok: true };
}

/** Liens Digiforma de la session (migration 55) : nom, lien, stagiaires concernés. */
export async function setDigiformaLinks(sessionId: string, input: DfLink[]): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  if (!Array.isArray(input) || input.length > 8) return { ok: false, error: 'Huit liens au maximum.' };
  const links: DfLink[] = [];
  for (const [i, l] of input.entries()) {
    const url = httpUrl(l?.url || '');
    if (!url) return { ok: false, error: `Lien ${i + 1} : colle un lien complet (qui commence par https://).` };
    const audience = (['all', 'group', 'others', 'custom'] as const).includes(l.audience as any) ? l.audience : 'all';
    links.push({
      id: /^[a-z0-9-]{1,40}$/i.test(String(l.id || '')) ? String(l.id) : `l${Date.now().toString(36)}${i}`,
      label: String(l.label || '').trim().slice(0, 80) || 'Session Digiforma',
      url,
      audience,
      ...(audience === 'custom' ? { trainee_ids: (l.trainee_ids || []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 200) } : {}),
    });
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from('sessions')
    .update({ digiforma_links: links.length ? links : null, digiforma_docs_url: links[0]?.url || null })
    .eq('id', sessionId);
  if (error) {
    // Sans la migration 55 : un seul lien, pour tous.
    if (links.length <= 1 && (!links[0] || links[0].audience === 'all')) {
      const { error: e2 } = await supabase.from('sessions').update({ digiforma_docs_url: links[0]?.url || null }).eq('id', sessionId);
      if (e2) return { ok: false, error: 'Exécute d’abord la migration 36 (supabase/migration_phase36.sql) dans Supabase.' };
    } else return { ok: false, error: 'Plusieurs liens : exécute d’abord la migration 55 (supabase/migration_phase55.sql) dans Supabase.' };
  }
  refreshSession(sessionId);
  return { ok: true };
}

/** « Pas de lien Digiforma pour cette session » (none = true) ou annulation. */
export async function setDigiformaNone(sessionId: string, none: boolean): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const value = none ? DF_NONE : null;
  let { error } = await supabase.from('sessions').update({ digiforma_links: null, digiforma_docs_url: value }).eq('id', sessionId);
  if (error) ({ error } = await supabase.from('sessions').update({ digiforma_docs_url: value }).eq('id', sessionId));
  if (error) return { ok: false, error: 'Exécute d’abord la migration 36 (supabase/migration_phase36.sql) dans Supabase.' };
  refreshSession(sessionId);
  return { ok: true };
}

export type DfCandidate = { sessionId: string; title: string; start: string; end: string; trainer: string | null; links: DfLink[] };

/**
 * Liens Digiforma à reprendre : sessions proches (3 semaines avant / après)
 * du même parcours ou qui ont des stagiaires en commun, avec un lien.
 */
export async function digiformaCandidates(sessionId: string): Promise<{ ok: true; list: DfCandidate[] } | { ok: false; error: string }> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  const { data: me } = await supabase.from('sessions').select('id, start_at, end_at, poec_id, session_trainees(trainee_id)').eq('id', sessionId).maybeSingle();
  if (!me) return { ok: false, error: 'Session introuvable.' };
  const day = 86400000;
  const from = new Date(new Date((me as any).start_at).getTime() - 21 * day).toISOString();
  const to = new Date(new Date((me as any).end_at).getTime() + 21 * day).toISOString();
  let { data, error } = await supabase
    .from('sessions')
    .select('id, title, start_at, end_at, poec_id, digiforma_docs_url, digiforma_links, trainers(full_name), session_trainees(trainee_id)')
    .neq('id', sessionId)
    .gte('end_at', from)
    .lte('start_at', to)
    .order('start_at');
  if (error) return { ok: false, error: 'Exécute d’abord la migration 55 (supabase/migration_phase55.sql) dans Supabase.' };
  const mine = new Set((((me as any).session_trainees as any[]) || []).map((t) => t.trainee_id));
  const list = ((data as any[]) || [])
    .filter((s) => readDfLinks(s).length)
    .filter((s) => ((me as any).poec_id && s.poec_id === (me as any).poec_id) || ((s.session_trainees as any[]) || []).some((t) => mine.has(t.trainee_id)))
    .map((s) => {
      const tr = Array.isArray(s.trainers) ? s.trainers[0] : s.trainers;
      return { sessionId: s.id, title: s.title, start: s.start_at, end: s.end_at, trainer: tr?.full_name || null, links: readDfLinks(s) };
    });
  return { ok: true, list };
}

/**
 * Corriger la formation du catalogue d'une session (erreur à l'import, mauvais
 * choix) ; « rename » reprend aussi l'intitulé du catalogue.
 */
export async function setSessionTemplate(sessionId: string, templateId: string | null, rename: boolean): Promise<ActionResult> {
  if (!(await requireManager())) return FORBIDDEN;
  const supabase = await createClient();
  let title: string | null = null;
  if (templateId) {
    const { data: tpl } = await supabase.from('templates').select('id, title').eq('id', templateId).maybeSingle();
    if (!tpl) return { ok: false, error: 'Formation introuvable dans le catalogue.' };
    title = (tpl as any).title;
  }
  const { error } = await supabase
    .from('sessions')
    .update({ template_id: templateId, ...(rename && title ? { title } : {}) })
    .eq('id', sessionId);
  if (error) return { ok: false, error: error.message };
  refreshSession(sessionId);
  return { ok: true };
}
