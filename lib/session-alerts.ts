import { parisNowKey } from '@/lib/paris-time';
import { readDfLinks, uncoveredTrainees, isDfNone } from '@/lib/digiforma-links';

/**
 * Relances côté équipe : sessions qui commencent d'ici la fin de la semaine
 * prochaine et qui ne sont pas prêtes (dont le lien Digiforma manquant).
 */

export type SessionAlert = {
  id: string;
  title: string;
  startAt: string;
  manager: string | null;
  reasons: string[];
  /** Urgent : commence dans 2 jours ou moins. */
  urgent: boolean;
};

export const ALERT_DAYS = 7;

/** Fin (exclue) de la période suivie : le lundi qui suit la semaine prochaine. */
export function alertHorizon(todayIso: string): string {
  const d = new Date(todayIso + 'T00:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7; // lundi = 0
  d.setUTCDate(d.getUTCDate() + (7 - dow) + 7);
  return d.toISOString().slice(0, 10);
}
export const ALERT_PERIOD = 'jusqu’à fin de semaine prochaine';

/**
 * Sessions dont des stagiaires n'ont pas de lien Digiforma : id → nombre de
 * stagiaires non couverts (0 = aucun lien du tout). Vide si la migration 36 manque.
 */
export async function sessionsWithoutDigiforma(supabase: any, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!ids.length) return out;
  let { data, error } = await supabase.from('sessions').select('id, poec_id, digiforma_docs_url, digiforma_links, session_trainees(trainee_id, status)').in('id', ids);
  if (error) ({ data, error } = await supabase.from('sessions').select('id, digiforma_docs_url').in('id', ids));
  if (error) return out;
  const rows = (data as any[]) || [];
  const poecIds = [...new Set(rows.map((r) => r.poec_id).filter(Boolean))];
  const groups = new Map<string, Set<string>>();
  if (poecIds.length) {
    const { data: members } = await supabase.from('poec_trainees').select('program_id, trainee_id').in('program_id', poecIds);
    for (const m of (members as any[]) || []) {
      if (!groups.has(m.program_id)) groups.set(m.program_id, new Set());
      groups.get(m.program_id)!.add(m.trainee_id);
    }
  }
  for (const r of rows) {
    if (isDfNone(r)) continue; // « Pas de lien pour cette session »
    const links = readDfLinks(r);
    if (!links.length) {
      out.set(r.id, 0);
      continue;
    }
    if (!r.session_trainees) continue;
    const validated = (r.session_trainees as any[]).filter((t) => t.status === 'validee').map((t) => t.trainee_id as string);
    const missing = uncoveredTrainees(links, validated, r.poec_id ? groups.get(r.poec_id) || new Set() : null).length;
    if (missing) out.set(r.id, missing);
  }
  return out;
}

export function sessionAlerts(rows: any[], todayIso: string, noDigiforma?: Map<string, number>): SessionAlert[] {
  const today = new Date(todayIso + 'T00:00:00Z').getTime();
  const nowKey = parisNowKey();
  const out: SessionAlert[] = [];
  for (const s of rows) {
    const trainees = (s.session_trainees as any[]) || [];
    const validated = trainees.filter((t) => t.status === 'validee').length;
    const waiting = trainees.filter((t) => t.status === 'en_attente').length;
    const reasons: string[] = [];
    if (s.status === 'brouillon') reasons.push('brouillon');
    else if (s.status !== 'confirmee') reasons.push('pas confirmée');
    if (!s.trainer_id) reasons.push('sans formateur');
    if (!validated) reasons.push('aucun stagiaire validé');
    const dfMissing = noDigiforma?.get(s.id);
    if (dfMissing === 0) reasons.push('lien Digiforma manquant');
    else if (dfMissing) reasons.push(`${dfMissing} stagiaire${dfMissing > 1 ? 's' : ''} sans lien Digiforma`);
    // Session commencée : un stagiaire encore « en attente » ne viendra plus, plus de relance.
    if (waiting && String(s.start_at).slice(0, 16) > nowKey) reasons.push(`${waiting} stagiaire${waiting > 1 ? 's' : ''} en attente`);
    if (!reasons.length) continue;
    const manager = Array.isArray(s.manager) ? s.manager[0] : s.manager;
    const days = Math.round((new Date(s.start_at.slice(0, 10) + 'T00:00:00Z').getTime() - today) / 86400000);
    out.push({ id: s.id, title: s.title, startAt: s.start_at, manager: manager?.full_name || null, reasons, urgent: days <= 2 });
  }
  return out.sort((a, b) => a.startAt.localeCompare(b.startAt));
}

/** « aujourd'hui », « demain », « dans 3 jours ». */
export function inDays(startAt: string, todayIso: string): string {
  const d = Math.round((new Date(startAt.slice(0, 10) + 'T00:00:00Z').getTime() - new Date(todayIso + 'T00:00:00Z').getTime()) / 86400000);
  return d <= 0 ? 'aujourd’hui' : d === 1 ? 'demain' : `dans ${d} jours`;
}

/** Pastille courte : « Aujourd’hui », « Demain », « J-3 ». */
export function daysLeft(startAt: string, todayIso: string): string {
  const d = Math.round((new Date(startAt.slice(0, 10) + 'T00:00:00Z').getTime() - new Date(todayIso + 'T00:00:00Z').getTime()) / 86400000);
  return d <= 0 ? 'Aujourd’hui' : d === 1 ? 'Demain' : `Dans ${d} jours`;
}
