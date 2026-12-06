import { trainingMinutes } from '@/lib/schedule';
import { isClosedHoliday } from '@/lib/holidays';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Renvoie le lundi (00:00 UTC) de la semaine contenant `date`. */
export function mondayOf(date: Date): Date {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay(); // 0 = dimanche
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d;
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * DAY_MS);
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

const DAY_LABELS = ['Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'];
const MONTHS = [
  'janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre',
];

export function weekDayLabels(monday: Date): string[] {
  return DAY_LABELS.slice(0, 5).map((label, i) => {
    const d = addDays(monday, i);
    return `${label} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 4)}.`;
  });
}

const FULL_DAY_NAMES = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

/** Lignes de la grille semaine : un objet par jour ouvré (lundi→vendredi, samedi s'il est demandé). */
export function weekDayRows(monday: Date, withSaturday = false): { iso: string; full: string; short: string; dateLabel: string }[] {
  return FULL_DAY_NAMES.slice(0, withSaturday ? 6 : 5).map((full, i) => {
    const d = addDays(monday, i);
    return {
      iso: isoDate(d),
      full,
      short: DAY_LABELS[i],
      dateLabel: `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 4)}.`,
    };
  });
}

export function fullDateLabel(date: Date): string {
  const dayName = FULL_DAY_NAMES[(date.getUTCDay() + 6) % 7] ?? '';
  return `${dayName} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

export function weekRangeLabel(monday: Date): string {
  const friday = addDays(monday, 4);
  const sameMonth = monday.getUTCMonth() === friday.getUTCMonth();
  const start = `${monday.getUTCDate()}${sameMonth ? '' : ' ' + MONTHS[monday.getUTCMonth()]}`;
  const end = `${friday.getUTCDate()} ${MONTHS[friday.getUTCMonth()]} ${friday.getUTCFullYear()}`;
  return `${start} – ${end}`;
}

/** Premier jour (00:00 UTC) du mois contenant `date`. */
export function firstOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

/** Dernier jour (00:00 UTC) du mois contenant `date`. */
export function lastOfMonth(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0));
}

export function monthLabel(date: Date): string {
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * Grille de semaines (lundi→vendredi) couvrant tout le mois de `date`,
 * y compris les jours des semaines à cheval sur le mois précédent/suivant.
 * Renvoie un tableau de semaines, chaque semaine étant un tableau de 5 dates.
 */
export function monthWeekGrid(date: Date, withSaturday = false): Date[][] {
  const start = mondayOf(firstOfMonth(date));
  const lastDay = lastOfMonth(date);
  const end = addDays(mondayOf(lastDay), 4); // vendredi de la dernière semaine
  const weeks: Date[][] = [];
  let cursor = start;
  while (cursor.getTime() <= end.getTime()) {
    const week: Date[] = [];
    for (let i = 0; i < (withSaturday ? 6 : 5); i++) week.push(addDays(cursor, i));
    weeks.push(week);
    cursor = addDays(cursor, 7);
  }
  return weeks;
}

export function isSameMonth(date: Date, reference: Date): boolean {
  return date.getUTCFullYear() === reference.getUTCFullYear() && date.getUTCMonth() === reference.getUTCMonth();
}

export function isSameDate(a: Date, b: Date): boolean {
  return isoDate(a) === isoDate(b);
}

/** Date (jour) au format court : "29 sept." */
export function shortDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 4)}.`;
}

function timeOf(iso: string): string {
  const d = new Date(iso);
  const h = String(d.getUTCHours()).padStart(2, '0');
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  return m === '00' ? `${h}h` : `${h}h${m}`;
}

/** true si le jour `dayIso` (YYYY-MM-DD) est couvert par la session [startAt, endAt]. */
export function dayIsInRange(dayIso: string, startAt: string, endAt: string): boolean {
  const startDay = startAt.slice(0, 10);
  const endDay = endAt.slice(0, 10);
  // Week-end : pas de session, sauf un samedi où elle commence ou finit (formation du samedi, ex. placée depuis Digiforma).
  const wd = new Date(dayIso.slice(0, 10) + 'T00:00:00Z').getUTCDay();
  if (wd === 0 || (wd === 6 && dayIso.slice(0, 10) !== startDay && dayIso.slice(0, 10) !== endDay)) return false;
  // Jour férié non travaillé : pas de formation ce jour-là (session décalée).
  return dayIso >= startDay && dayIso <= endDay && !isClosedHoliday(dayIso);
}

/** true si la session dure plus d'une journée civile. */
export function isMultiDay(startAt: string, endAt: string): boolean {
  return startAt.slice(0, 10) !== endAt.slice(0, 10);
}

/**
 * Libellé lisible de la période d'une session, adapté selon qu'elle dure
 * un seul jour (horaires seuls) ou plusieurs jours (dates + heures).
 */
export function formatSessionPeriod(startAt: string, endAt: string): string {
  if (!isMultiDay(startAt, endAt)) {
    return `${timeOf(startAt)} → ${timeOf(endAt)}`;
  }
  return `${shortDate(startAt)} ${timeOf(startAt)} → ${shortDate(endAt)} ${timeOf(endAt)}`;
}

export type DayOverride = { day: string; start_time: string; end_time: string };

/**
 * Horaire effectif d'un jour donné d'une session : celui défini spécifiquement
 * pour ce jour (session_days) s'il existe, sinon l'heure de début/fin de la
 * session appliquée à chaque jour par défaut.
 */
/**
 * Jour sans formation dans une session (ex. pas de créneau ce jour-là sur
 * Digiforma, même si le férié est travaillé) : horaire du jour « 00:00–00:00 ».
 */
export function isOffDay(overrides: DayOverride[] | undefined, dayIso: string): boolean {
  const o = overrides?.find((x) => x.day === dayIso);
  return Boolean(o && o.start_time.slice(0, 5) === o.end_time.slice(0, 5));
}

/** Jours de formation réels d'une session : jours ouvrés, sans les jours sans formation. */
export function trainingDays(startAt: string, endAt: string, overrides: DayOverride[] = []): string[] {
  return weekdaysBetween(startAt, endAt).filter((d) => !isOffDay(overrides, d));
}

export function effectiveDayTime(
  dayIso: string,
  startAt: string,
  endAt: string,
  overrides: DayOverride[]
): { start: string; end: string } {
  const override = overrides.find((o) => o.day === dayIso);
  if (override) return { start: override.start_time.slice(0, 5), end: override.end_time.slice(0, 5) };
  return { start: timeOf(startAt).replace('h', ':').padEnd(5, '0'), end: timeOf(endAt).replace('h', ':').padEnd(5, '0') };
}

export function formatHHMM(time: string): string {
  return time.length >= 5 ? time.slice(0, 5).replace(':', 'h') : time;
}

/** Toutes les dates (YYYY-MM-DD) couvertes par [startAt, endAt], bornes incluses. */
export function daysBetween(startAt: string, endAt: string): string[] {
  const start = new Date(startAt.slice(0, 10) + 'T00:00:00Z');
  const end = new Date(endAt.slice(0, 10) + 'T00:00:00Z');
  const days: string[] = [];
  let cursor = start;
  while (cursor.getTime() <= end.getTime()) {
    days.push(isoDate(cursor));
    cursor = addDays(cursor, 1);
  }
  return days;
}

/**
 * Jours de formation d'une session : comme daysBetween, sans les samedis/dimanches
 * ni les jours fériés non travaillés (décision de la direction dans CF Congés).
 */
export function weekdaysBetween(startAt: string, endAt: string): string[] {
  const first = startAt.slice(0, 10);
  const last = endAt.slice(0, 10);
  return daysBetween(startAt, endAt).filter((iso) => {
    const weekday = new Date(iso + 'T00:00:00Z').getUTCDay();
    // Samedi compté seulement s'il ouvre ou ferme la session (formation du samedi).
    const saturdayOk = weekday === 6 && (iso === first || iso === last);
    return weekday !== 0 && (weekday !== 6 || saturdayOk) && !isClosedHoliday(iso);
  });
}

/** Une session a lieu l'un de ces samedis (elle y commence ou y finit). */
export function hasSaturdaySession(saturdays: string[], sessions: { start_at: string; end_at: string }[]): boolean {
  return sessions.some((x) => saturdays.some((d) => (x.start_at.slice(0, 10) === d || x.end_at.slice(0, 10) === d) && !isClosedHoliday(d)));
}

/**
 * Formation un samedi = un évènement du planning programmé ce samedi-là
 * (il commence ou finit le samedi). Les sessions sautent toujours le week-end,
 * et un évènement de plusieurs semaines (stage…) ne fait pas apparaître le samedi.
 */
export function hasSaturdayEvent(saturdays: string[], events: { start_date: string; end_date: string }[]): boolean {
  return events.some((e) => saturdays.some((d) => (e.start_date.slice(0, 10) === d || e.end_date.slice(0, 10) === d) && !isClosedHoliday(d)));
}

/**
 * Nombre d'heures de formation d'une session : somme, sur chaque jour ouvré
 * couvert, de l'horaire effectif du jour, pause déjeuner (12h–13h) déduite.
 */
export function sessionHours(startAt: string, endAt: string, overrides: DayOverride[] = []): number {
  return Math.round(dayHours(startAt, endAt, overrides).reduce((n, d) => n + d.minutes, 0) / 6) / 10;
}

/** Détail jour par jour des minutes de formation d'une session. */
export function dayHours(startAt: string, endAt: string, overrides: DayOverride[] = []): { day: string; minutes: number }[] {
  const days = trainingDays(startAt, endAt, overrides);
  const list = days.length ? days : [startAt.slice(0, 10)];
  return list.map((day) => {
    const { start, end } = effectiveDayTime(day, startAt, endAt, overrides);
    return { day, minutes: trainingMinutes(start, end) };
  });
}

/** 7.5 → « 7 h 30 », 21 → « 21 h » (jamais de décimales). */
export function formatHours(h: number): string {
  const total = Math.round((Number(h) || 0) * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return mm ? `${hh} h ${String(mm).padStart(2, '0')}` : `${hh} h`;
}

/** Nom d'un module d'une journée : « Lun. 16/11 » (au lieu de « Jour 1 »). */
export function dayModuleName(day: string): string {
  const d = new Date(day.slice(0, 10) + 'T12:00:00Z');
  const w = ['Dim.', 'Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.'][d.getUTCDay()];
  return `${w} ${day.slice(8, 10)}/${day.slice(5, 7)}`;
}

/** Module nommé automatiquement par jour (« Jour 3 » ou « Lun. 16/11 ») : remplaçable par les vrais modules. */
export const isDayModuleName = (name: string) => /^(jour\s*\d+|(dim|lun|mar|mer|jeu|ven|sam)\.?\s\d{2}\/\d{2})$/i.test(name.trim());
