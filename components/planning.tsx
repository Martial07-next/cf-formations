'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { askConfirm } from '@/lib/confirm-dialog';
import { PlaceWizard } from '@/components/place-wizard';
import type { CatalogMatch } from '@/lib/catalog-match';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight, Plus, Search, Clock, Users, CornerDownRight, X, Inbox, Wrench, CalendarOff, CalendarPlus, CalendarDays, FolderCheck, Receipt, Hourglass, ClipboardCheck, FileClock, AlertTriangle, Keyboard, Building2, Link2, Trash2, CheckCircle2, PenLine } from 'lucide-react';
import { dossierBadgeLabel, type DossierBadge } from '@/lib/billing';
import { PHASE_LABEL, dayPhase, type SessionPhase } from '@/lib/session-phase';
import { createSession } from '@/app/sessions/actions';
import { markForecastPlaced } from '@/app/previsionnel/actions';
import { livePlanningProgress } from '@/app/digiforma/actions';
import { type FormTemplate, type SessionFormDefaults } from '@/components/session-form';
import { SessionWizard } from '@/components/session-wizard';
import { SESSION_STATUSES, SESSION_STATUS_LABEL } from '@/lib/status';
import { DEFAULT_TRAINER_COLOR } from '@/lib/colors';
import { absenceFor, absenceText, type Absence } from '@/lib/absences';
import { EVENT_KIND, eventOnDay, eventRoomId, eventSlot, eventTimeLabel, type PlanningEvent } from '@/lib/events';
import { DayChips, DayDetails, EventForm, EventIcon } from '@/components/planning-events';
import { UsefulLinksButton, type TemplateLinks } from '@/components/useful-links';
import type { UsefulLink } from '@/lib/links';
import { trainersOf, trainerOn, externalOn, type DayTrainerMap } from '@/lib/day-trainers';
import { holidayOn, isClosedHoliday } from '@/lib/holidays';
import {
  addDays,
  mondayOf,
  isoDate,
  weekDayRows,
  hasSaturdayEvent,
  hasSaturdaySession,
  weekRangeLabel,
  monthWeekGrid,
  monthLabel,
  isSameMonth,
  dayIsInRange,
  isOffDay,
  effectiveDayTime,
  type DayOverride,
  fullDateLabel,
} from '@/lib/week';

type Room = {
  id: string;
  name: string;
  capacity: number;
  is_holding: boolean | null;
  status?: string | null;
  location?: string | null;
  /** Formations réalisables dans la salle (vide = toutes). */
  template_ids?: string[];
};
type Trainer = { id: string; full_name: string; color: string | null; status: string | null };
type SessionRow = {
  id: string;
  title: string;
  status: 'confirmee' | 'planifiee' | 'brouillon';
  start_at: string;
  end_at: string;
  room_id: string;
  trainer_id: string | null;
  max_trainees: number | null;
  trainers: { full_name: string; color: string | null } | { full_name: string; color: string | null }[] | null;
  rooms?: { name: string } | { name: string }[] | null;
  session_trainees?: { status: string }[] | null;
};

function one<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? v[0] ?? null : v;
}

function validatedCount(s: SessionRow): number {
  return (s.session_trainees || []).filter((t) => t.status === 'validee').length;
}

/** Stagiaires en attente de validation : la session n'est pas encore confirmée pour eux. */
function waitingCount(s: SessionRow): number {
  return (s.session_trainees || []).filter((t) => t.status === 'en_attente').length;
}

function colorOf(s: SessionRow): string {
  return one(s.trainers)?.color || DEFAULT_TRAINER_COLOR;
}

function StatusPill({ status, phase = null }: { status: string; phase?: SessionPhase }) {
  if (phase) return <span className={`status-pill ${phase}`}>{PHASE_LABEL[phase]}</span>;
  return <span className={`status-pill ${status}`}>{SESSION_STATUS_LABEL[status] ?? status}</span>;
}

function SessionCard({
  s,
  dIso,
  overrides,
  absence,
  info,
  dossier = null,
  replacement = null,
  external = null,
  started = false,
  reserved = 0,
  pendingSeats = 0,
  missingTitles = 0,
  dfInfo = null,
  poec = null,
  by = null,
  mine = false,
  phase = null,
  index = 0,
}: {
  /** Ordre d'apparition (animation en cascade). */
  index?: number;
  /** En cours / terminée (selon la date). */
  phase?: SessionPhase;
  /** Session du formateur connecté. */
  mine?: boolean;
  s: SessionRow;
  dIso: string;
  overrides: DayOverride[];
  absence: Absence | null;
  info?: { modules: string[]; present: number };
  dossier?: DossierBadge | null;
  /** Remplaçant ce jour-là (le formateur principal ne vient pas). */
  replacement?: { full_name: string; color: string | null } | null;
  /** Certificateur externe ce jour-là (le formateur est libre). */
  external?: string | null;
  /** Session commencée : les stagiaires en attente ne viendront pas, on ne les affiche plus. */
  started?: boolean;
  /** Places réservées par entreprise, sans nom. */
  reserved?: number;
  /** Places d'entreprise en attente : ajoutées aux stagiaires en attente. */
  pendingSeats?: number;
  /** Titres d'habilitation demandés (recyclage) pas encore fournis. */
  missingTitles?: number;
  /** Rappel Digiforma : émargements à signer, satisfaction à chaud. */
  dfInfo?: { text: string; ok: boolean } | null;
  /** Parcours POEC auquel appartient la session. */
  poec?: string | null;
  /** Créée par (compte de l'équipe). */
  by?: string | null;
}) {
  const isStart = s.start_at.slice(0, 10) === dIso;
  const principal = one(s.trainers)?.full_name;
  const trainer = external ? `Certificateur externe : ${external}` : replacement ? replacement.full_name : principal;
  // Avec des modules : stagiaires réellement présents ce jour-là.
  const count = (info ? info.present : validatedCount(s)) + reserved;
  const { start, end } = effectiveDayTime(dIso, s.start_at, s.end_at, overrides);
  return (
    <Link
      href={s.start_at.slice(0, 10) !== s.end_at.slice(0, 10) ? `/sessions/${s.id}?jour=${dIso}` : `/sessions/${s.id}`}
      className={`session-card ${s.status}${isStart ? '' : ' continuation'}${mine ? ' mine' : ''}${phase === 'terminee' ? ' ended' : ''}${phase === 'en-cours' ? ' live-now' : ''}`}
      style={{ ['--c' as any]: replacement ? replacement.color || DEFAULT_TRAINER_COLOR : colorOf(s), ['--i' as any]: Math.min(index, 18) }}
      title={`${s.title} (${SESSION_STATUS_LABEL[s.status]})${external ? ` · certificateur externe (${external}) : ${principal || 'le formateur'} est libre` : replacement ? ` · ${replacement.full_name} remplace ${principal || ''}` : ''}`}
    >
      <span className="sc-top">
        <StatusPill status={s.status} phase={phase} />
        <span className="sc-count" title={`Stagiaires validés${reserved ? ` + ${reserved} place${reserved > 1 ? 's' : ''} réservée${reserved > 1 ? 's' : ''} sans nom` : ''} / places`}>
          <Users size={11} aria-hidden /> {count}{s.max_trainees != null ? `/${s.max_trainees}` : ''}
        </span>
        {!started && waitingCount(s) + pendingSeats > 0 && (
          <span className="sc-waiting" title={`${waitingCount(s)} stagiaire${waitingCount(s) > 1 ? 's' : ''} en attente de validation${pendingSeats ? ` + ${pendingSeats} place${pendingSeats > 1 ? 's' : ''} d’entreprise en attente` : ''}`}>
            <Hourglass size={10} aria-hidden /> {waitingCount(s) + pendingSeats} en attente
          </span>
        )}
      </span>
      {poec && <span className="sc-poec" title={`Parcours : ${poec}`}>{poec}</span>}
      <span className="sc-title">
        {!isStart && <CornerDownRight size={12} aria-label="suite" style={{ verticalAlign: '-2px', marginRight: 3 }} />}
        {s.title}
      </span>
      {info && info.modules.length > 0 && (
        <span className="sc-modules" aria-label={`Modules du jour : ${info.modules.join(', ')}`}>
          {info.modules.map((m) => (
            <span key={m} className="sc-module" title={m}>{m}</span>
          ))}
        </span>
      )}
      <span className="sc-meta">
        <span><Clock size={11} aria-hidden /> {start} – {end}</span>
        <span className="sc-trainer">{trainer || 'Formateur à définir'}</span>
      </span>
      {absence && (
        <span className="sc-absence"><CalendarOff size={11} aria-hidden /> Formateur {absenceText(absence)}</span>
      )}
      {dfInfo && (
        <span className={`sc-df${dfInfo.ok ? ' ok' : ''}`} title="Relu sur Digiforma (émargements et satisfaction à chaud)">
          {dfInfo.ok ? <CheckCircle2 size={11} aria-hidden /> : <PenLine size={11} aria-hidden />} {dfInfo.text}
        </span>
      )}
      {missingTitles > 0 && (
        <span className="sc-titles" title="Recyclage : titre d’habilitation actuel demandé (tour de table, fichier ou QR code). Sans titre, l’attestation reste bloquée.">
          <AlertTriangle size={11} aria-hidden /> {missingTitles} titre{missingTitles > 1 ? 's' : ''} d’habilitation demandé{missingTitles > 1 ? 's' : ''}
        </span>
      )}
      {replacement && (
        <span className="sc-replaced">Remplace {principal || 'le formateur'}</span>
      )}
      {external && (
        <span className="sc-replaced">{principal || 'Le formateur'} libre ce jour</span>
      )}
      {by && <span className="sc-by">Session créée par {by}</span>}
      {dossier && (
        <span className={`sc-dossier ${dossier.kind}`} title={dossierBadgeLabel(dossier)}>
          <DossierIcon badge={dossier} />
          {dossier.n ? <b className="sc-dossier-n">{dossier.n}</b> : null}
          <span className="sc-dossier-label">{dossierBadgeLabel(dossier)}</span>
        </span>
      )}
    </Link>
  );
}

export function Planning({
  view,
  canEdit,
  myTrainerId,
  rooms,
  trainers,
  templates,
  sessions,
  dayOverrides,
  mondayIso,
  monthAnchorIso,
  dayIso,
  todayIso,
  workshops,
  absences,
  dayInfo = {},
  events = [],
  employees = [],
  companies = [],
  usefulLinks = [],
  templateLinks = [],
  dossierBadge = {},
  dayTrainers = {},
  reservedSeats = {},
  reservedPending = {},
  missingTitles = {},
  dfProgress = {},
  poecTitles = {},
  createdBy = {},
  alerts = null,
  toAssign = [],
  toAssignWeek = null,
  autoPlace = null,
  toAssignPrograms = [],
  mine = null,
  nowKey = '',
  forecastPrefill = null,
  renderedAt = 0,
}: {
  view: 'day' | 'week' | 'month';
  canEdit: boolean;
  myTrainerId: string | null;
  rooms: Room[];
  trainers: Trainer[];
  templates: FormTemplate[];
  sessions: SessionRow[];
  dayOverrides: Record<string, DayOverride[]>;
  mondayIso: string;
  monthAnchorIso: string;
  dayIso: string;
  todayIso: string;
  workshops: { id: string; room_id: string; name: string }[];
  absences: Absence[];
  dayInfo?: Record<string, Record<string, { modules: string[]; present: number }>>;
  /** Évènements (repas, CACES/SST, recrutement, forums…) : aperçu, sans blocage. */
  events?: PlanningEvent[];
  /** Salariés proposés dans le formulaire d'évènement (migration 40). */
  employees?: { id: string; name: string }[];
  /** Entreprises de la base de stagiaires (formation INTRA). */
  companies?: { name: string; trainees: number }[];
  usefulLinks?: UsefulLink[];
  templateLinks?: TemplateLinks[];
  /** Pastille dossier / facturation de chaque session. */
  dossierBadge?: Record<string, DossierBadge>;
  /** Remplaçants certains jours : session → jour → formateur. */
  dayTrainers?: DayTrainerMap;
  /** Places réservées par entreprise encore sans nom, par session. */
  reservedSeats?: Record<string, number>;
  /** Places d'entreprise en attente (hors capacité), par session. */
  reservedPending?: Record<string, number>;
  /** Titres d'habilitation manquants par session (recyclage). */
  missingTitles?: Record<string, number>;
  /** Ce qui reste à faire sur Digiforma (émargements, satisfaction à chaud) : résumé court. */
  dfProgress?: Record<string, { text: string; ok: boolean }>;
  poecTitles?: Record<string, string>;
  createdBy?: Record<string, string>;
  /** Bandeau de relances (équipe). */
  alerts?: React.ReactNode;
  /** Sessions importées de Digiforma, sans salle : listées sous le planning (pas dans la grille). */
  toAssign?: ToAssign[];
  /** Lundi de la semaine des modules (vue semaine / jour) ; null en vue mois (regroupés par semaine). */
  toAssignWeek?: string | null;
  /** Prévisionnel › « Positionner » une session Digiforma : fenêtre « Placer » ouverte d'office. */
  autoPlace?: { key: string; roomId: string | null; trainerId: string | null } | null;
  /** Parcours de la plateforme (choix du parcours d'un module). */
  toAssignPrograms?: { id: string; title: string }[];
  /** Heure de Paris « 2026-10-19T09:30 » (en cours / terminée). */
  nowKey?: string;
  /** Prévision à positionner : l'assistant de session s'ouvre prérempli (configuration complète). */
  forecastPrefill?: { id: string; defaults: SessionFormDefaults } | null;
  /** Formateur : ses formations, affichées en premier. */
  mine?: React.ReactNode;
  /** Heure du rendu serveur : une page restaurée (retour arrière) trop ancienne est rechargée. */
  renderedAt?: number;
}) {
  const monday = new Date(mondayIso + 'T00:00:00Z');
  const monthAnchor = new Date(monthAnchorIso + 'T00:00:00Z');
  const dayAnchor = new Date(dayIso + 'T00:00:00Z');
  const router = useRouter();
  const searchParams = useSearchParams();
  // Suivi en direct : pastilles et relances à jour quand on revient sur l'onglet, et toutes les minutes.
  useEffect(() => {
    const refresh = () => document.visibilityState === 'visible' && router.refresh();
    if (renderedAt && Date.now() - renderedAt > 15000) router.refresh();
    const t = setInterval(refresh, 60000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('pageshow', refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('pageshow', refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  const [query, setQuery] = useState('');
  const [trainerFilter, setTrainerFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [formDefaults, setFormDefaults] = useState<SessionFormDefaults>({});
  const [formKey, setFormKey] = useState(0);
  const [isPending, startTransition] = useTransition();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const workshopRef = useRef<HTMLDialogElement>(null);
  const eventRef = useRef<HTMLDialogElement>(null);
  const [eventPanel, setEventPanel] = useState<
    { mode: 'day'; day: string } | { mode: 'form'; event: PlanningEvent | null; day?: string } | null
  >(null);
  const eventsOn = (day: string) => events.filter((e) => eventOnDay(e, day));
  // Évènement dans une salle CF Réseaux (son « Lieu ») : il occupe la salle à ses horaires, affiché dans sa case.
  const eventRoom = useMemo(() => new Map(events.filter((e) => e.kind !== 'stage').map((e) => [e.id, eventRoomId(e.location, rooms as any)] as const)), [events, rooms]);
  const roomEventsOn = (day: string, roomId: string) => events.filter((e) => eventRoom.get(e.id) === roomId && eventOnDay(e, day));
  // À côté du jour : seulement les évènements sans salle CF Réseaux.
  const sideEventsOn = (day: string) => eventsOn(day).filter((e) => !eventRoom.get(e.id));
  const absentOn = (day: string) => absences.filter((a) => a.start_date <= day && a.end_date >= day);
  function openDay(day: string) {
    setEventPanel({ mode: 'day', day });
    eventRef.current?.showModal();
  }
  function openEventForm(event: PlanningEvent | null, day?: string) {
    setEventPanel({ mode: 'form', event, day });
    if (!eventRef.current?.open) eventRef.current?.showModal();
  }
  const [workshopRoom, setWorkshopRoom] = useState<Room | null>(null);

  const holdingIds = useMemo(() => new Set(rooms.filter((r) => r.is_holding).map((r) => r.id)), [rooms]);
  const shown = useMemo(
    () =>
      sessions.filter((s) => {
        // Sessions « À affecter » (Digiforma, sans salle) : dans la section sous le planning, pas dans la grille.
        if (holdingIds.has(s.room_id)) return false;
        if (trainerFilter === 'none' ? s.trainer_id : trainerFilter && !trainersOf(dayTrainers, s).includes(trainerFilter)) return false;
        if (statusFilter && s.status !== statusFilter) return false;
        if (!query) return true;
        const trainer = one(s.trainers)?.full_name ?? '';
        return `${s.title} ${trainer}`.toLowerCase().includes(query.toLowerCase());
      }),
    [sessions, query, trainerFilter, statusFilter, dayTrainers, holdingIds]
  );

  // Formateurs présents sur la période (légende des couleurs).
  const visibleTrainers = useMemo(() => {
    const ids = new Set(sessions.flatMap((s) => trainersOf(dayTrainers, s)));
    return trainers.filter((t) => ids.has(t.id));
  }, [sessions, trainers, dayTrainers]);

  const holding = rooms.filter((r) => r.is_holding);
  const holdingWithSessions = holding.filter((r) => shown.some((s) => s.room_id === r.id));
  // Formations extérieures (INTRA, migration 44) : une colonne par formation,
  // seulement sur la période où elle a lieu.
  const isExternal = (r: Room) => r.status === 'exterieur';
  // Même entreprise écrite pareil (accents, majuscules, espaces ignorés) : une seule colonne INTRA.
  const intraKey = (r: Room) => r.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const intraCol = new Map<string, string>();
  const externalWithSessions: Room[] = [];
  {
    const firstOfKey = new Map<string, Room>();
    for (const r of rooms.filter((x) => isExternal(x) && shown.some((s) => s.room_id === x.id))) {
      const k = intraKey(r);
      const head = firstOfKey.get(k);
      if (head) intraCol.set(r.id, head.id);
      else {
        firstOfKey.set(k, r);
        externalWithSessions.push(r);
      }
    }
  }
  const colOf = (roomId: string) => intraCol.get(roomId) || roomId;
  const gridRooms = [...holdingWithSessions, ...rooms.filter((r) => !r.is_holding && !isExternal(r)), ...externalWithSessions];

  // La grille tient toujours dans la largeur de l'écran (pas de défilement) :
  // les cartes se compactent selon la place disponible par salle.
  const gridRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [density, setDensity] = useState<'comfort' | 'dense' | 'tight' | 'agenda'>('comfort');
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const per = (el.clientWidth - 90) / Math.max(1, gridRooms.length);
      // Trop de salles pour la largeur : agenda jour par jour (lisible, sans défilement).
      setDensity(per >= 175 ? 'comfort' : per >= 128 ? 'dense' : per >= 96 ? 'tight' : 'agenda');
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [gridRooms.length, view]);

  // Navigation dans le planning : l'affichage actuel reste visible (atténué)
  // pendant le chargement, puis la nouvelle période glisse dans le bon sens.
  const [navPending, startNav] = useTransition();
  const [dir, setDir] = useState<'next' | 'prev' | 'none'>('none');
  const anchorIso = view === 'day' ? dayIso : view === 'week' ? mondayIso : monthAnchorIso;
  function setParams(mut: (p: URLSearchParams) => void, direction: 'next' | 'prev' | 'none' = 'none') {
    const params = new URLSearchParams(searchParams);
    mut(params);
    setDir(direction);
    startNav(() => router.push(`/?${params.toString()}`, { scroll: false }));
  }
  const anchorIncludesToday =
    view === 'day' ? dayIso === todayIso : view === 'week' ? isoDate(mondayOf(new Date(todayIso + 'T00:00:00Z'))) === mondayIso : todayIso.slice(0, 7) === monthAnchorIso.slice(0, 7);
  const dirTo = (iso: string) => (iso > anchorIso ? 'next' : iso < anchorIso ? 'prev' : 'none');

  // Périodes voisines préchargées : précédente / suivante quasi instantanées.
  useEffect(() => {
    const url = (key: string, value: string) => {
      const p = new URLSearchParams(searchParams);
      p.set('view', view);
      p.set(key, value);
      return `/?${p.toString()}`;
    };
    const urls =
      view === 'week'
        ? [url('week', isoDate(addDays(monday, 7))), url('week', isoDate(addDays(monday, -7)))]
        : view === 'month'
          ? [1, -1].map((n) => url('month', isoDate(new Date(Date.UTC(monthAnchor.getUTCFullYear(), monthAnchor.getUTCMonth() + n, 1))).slice(0, 7)))
          : [url('day', isoDate(addDays(dayAnchor, 1))), url('day', isoDate(addDays(dayAnchor, -1)))];
    const t = window.setTimeout(() => urls.forEach((u) => router.prefetch(u)), 600);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, anchorIso]);

  function goToWeek(offsetDays: number) {
    setParams((p) => {
      p.set('view', 'week');
      p.set('week', isoDate(addDays(monday, offsetDays)));
    }, offsetDays > 0 ? 'next' : 'prev');
  }

  function goToDay(offsetDays: number) {
    let d = addDays(dayAnchor, offsetDays);
    const weekday = d.getUTCDay();
    if (weekday === 6) d = addDays(d, offsetDays > 0 ? 2 : -1);
    else if (weekday === 0) d = addDays(d, offsetDays > 0 ? 1 : -2);
    setParams((p) => {
      p.set('view', 'day');
      p.set('day', isoDate(d));
    }, offsetDays > 0 ? 'next' : 'prev');
  }

  function goToMonth(offsetMonths: number) {
    const d = new Date(Date.UTC(monthAnchor.getUTCFullYear(), monthAnchor.getUTCMonth() + offsetMonths, 1));
    setParams((p) => {
      p.set('view', 'month');
      p.set('month', isoDate(d).slice(0, 7));
    }, offsetMonths > 0 ? 'next' : 'prev');
  }

  function step(dir: 1 | -1) {
    if (view === 'day') goToDay(dir);
    else if (view === 'week') goToWeek(7 * dir);
    else goToMonth(dir);
  }

  function switchView(next: 'day' | 'week' | 'month') {
    if (next === view) return;
    setParams((p) => p.set('view', next));
  }

  // Aller directement à une date (icône calendrier), en gardant la vue choisie.
  function goToDate(iso: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return;
    const d = new Date(iso + 'T00:00:00Z');
    setParams((p) => {
      p.set('view', view);
      if (view === 'day') {
        const wd = d.getUTCDay();
        p.set('day', isoDate(wd === 6 ? addDays(d, 2) : wd === 0 ? addDays(d, 1) : d));
      } else if (view === 'week') p.set('week', isoDate(mondayOf(d)));
      else p.set('month', iso.slice(0, 7));
    }, dirTo(view === 'week' ? isoDate(mondayOf(d)) : view === 'month' ? `${iso.slice(0, 7)}-01` : iso));
  }

  function goToday() {
    const target = view === 'day' ? todayIso : view === 'week' ? isoDate(mondayOf(new Date(todayIso + 'T00:00:00Z'))) : `${todayIso.slice(0, 7)}-01`;
    setParams((p) => {
      p.delete('week');
      p.delete('month');
      p.delete('day');
    }, dirTo(target));
  }

  // Raccourcis clavier (liste affichée dans « Raccourcis », chaque ligne est aussi cliquable).
  const [helpOpen, setHelpOpen] = useState(false);
  // Raccourcis : seulement avec une souris / un clavier (rien sur téléphone ou tablette tactile).
  const [finePointer, setFinePointer] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(pointer: fine) and (min-width: 1025px)');
    const update = () => setFinePointer(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  const periodWord = view === 'day' ? 'Jour' : view === 'week' ? 'Semaine' : 'Mois';
  const shortcutItems: Shortcut[] = [
    { keys: ['←'], match: (e) => e.key === 'ArrowLeft', label: `${periodWord} précédent${view === 'week' ? 'e' : ''}`, run: () => step(-1) },
    { keys: ['→'], match: (e) => e.key === 'ArrowRight', label: `${periodWord} suivant${view === 'week' ? 'e' : ''}`, run: () => step(1) },
    { keys: ['T'], match: (e) => e.key.toLowerCase() === 't', label: 'Revenir à aujourd’hui', run: goToday },
    { keys: ['J'], match: (e) => e.key.toLowerCase() === 'j', label: 'Vue Jour', run: () => switchView('day') },
    { keys: ['S'], match: (e) => e.key.toLowerCase() === 's', label: 'Vue Semaine', run: () => switchView('week') },
    { keys: ['M'], match: (e) => e.key.toLowerCase() === 'm', label: 'Vue Mois', run: () => switchView('month') },
    ...(canEdit ? [{ keys: ['N'], match: (e: KeyboardEvent) => e.key.toLowerCase() === 'n', label: 'Nouvelle session', run: () => openForm({}) }] : []),
    { keys: ['/'], match: (e) => e.key === '/', label: 'Rechercher une formation', run: () => document.querySelector<HTMLInputElement>('.toolbar .search input')?.focus() },
  ];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (!finePointer) return;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (e.key === 'Escape' && helpOpen) return setHelpOpen(false);
      if (e.key === '?') {
        e.preventDefault();
        return setHelpOpen((v) => !v);
      }
      const hit = shortcutItems.find((s) => s.match(e));
      if (!hit) return;
      e.preventDefault();
      setHelpOpen(false);
      hit.run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Téléphone : glisser à gauche / droite sur le planning change de période.
  const touch = useRef<{ x: number; y: number; t: number } | null>(null);
  const swipe = {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      touch.current = { x: t.clientX, y: t.clientY, t: Date.now() };
    },
    onTouchEnd: (e: React.TouchEvent) => {
      const s = touch.current;
      touch.current = null;
      if (!s || window.innerWidth > 760) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Math.abs(dx) > 70 && Math.abs(dy) < 45 && Date.now() - s.t < 600) step(dx < 0 ? 1 : -1);
    },
  };

  // Nouvelle session : assistant en étapes (informations, modules, stagiaires, finaliser).
  const [wizardOpen, setWizardOpen] = useState(false);
  const createdId = useRef<string | null>(null);
  function openForm(defaults: SessionFormDefaults = {}) {
    setFormError(null);
    setFormDefaults(defaults);
    setFormKey((k) => k + 1);
    setWizardOpen(true);
    createdId.current = null;
    dialogRef.current?.showModal();
  }
  // Lien « Nouvelle session » du tableau de bord (/?creer=1) : formulaire ouvert d'office.
  const wantsCreate = searchParams.get('creer') === '1';
  useEffect(() => {
    if (!wantsCreate || !canEdit) return;
    openForm({});
    const p = new URLSearchParams(searchParams);
    p.delete('creer');
    router.replace(p.size ? `/?${p}` : '/', { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantsCreate]);
  // Suivi Digiforma en direct : sessions en cours relues (émargements, satisfaction) tant que le planning est ouvert.
  const liveIds = sessions
    .filter((s) => s.start_at.slice(0, 10) <= todayIso && s.end_at.slice(0, 10) >= isoDate(addDays(new Date(todayIso + 'T00:00:00Z'), -1)) && s.status !== 'brouillon')
    .map((s) => s.id)
    .join(',');
  useEffect(() => {
    if (!liveIds) return;
    let alive = true;
    const read = async () => {
      if (document.visibilityState !== 'visible') return;
      const r = await livePlanningProgress(liveIds.split(',')).catch(() => null);
      if (alive && r?.updated) router.refresh();
    };
    const first = setTimeout(read, 4000);
    const t = setInterval(read, 180_000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveIds]);
  // Prévisionnel › « Positionner sur le planning » : configuration complète de la session, préremplie.
  const forecastId = useRef<string | null>(null);
  useEffect(() => {
    if (!forecastPrefill || !canEdit) return;
    forecastId.current = forecastPrefill.id;
    openForm(forecastPrefill.defaults);
    const p = new URLSearchParams(searchParams);
    p.delete('prevision');
    router.replace(p.size ? `/?${p}` : '/', { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forecastPrefill?.id]);


  // Samedi : affiché seulement si un évènement (formation du samedi) y est programmé.
  // Samedi aussi si une session y commence ou y finit (formation du samedi placée depuis Digiforma).
  const weekSats = [isoDate(addDays(monday, 5))];
  const monthSats = monthWeekGrid(monthAnchor).map((w) => isoDate(addDays(w[0], 5)));
  const weekSaturday = view === 'week' && (hasSaturdayEvent(weekSats, events) || hasSaturdaySession(weekSats, shown));
  const monthSaturday = view === 'month' && (hasSaturdayEvent(monthSats, events) || hasSaturdaySession(monthSats, shown));
  const dayRows =
    view === 'day' ? [{ iso: dayIso, full: fullDateLabel(dayAnchor), short: '', dateLabel: '' }] : weekDayRows(monday, weekSaturday);
  const weeks = view === 'month' ? monthWeekGrid(monthAnchor, monthSaturday) : [];
  const monthDayLabels = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', ...(monthSaturday ? ['Samedi'] : [])];
  // Libellé court en vue Jour (« Vendredi 30 oct. ») : la barre tient sur une ligne.
  const periodLabel =
    view === 'day'
      ? dayAnchor.toLocaleDateString('fr-FR', {
          weekday: 'long',
          day: 'numeric',
          month: 'short',
          ...(dayIso.slice(0, 4) !== todayIso.slice(0, 4) ? { year: 'numeric' } : {}),
          timeZone: 'UTC',
        })
      : view === 'week'
        ? weekRangeLabel(monday)
        : monthLabel(monthAnchor);
  const filtersActive = Boolean(query || trainerFilter || statusFilter);

  // Ordre d'apparition des cartes (léger décalage, animation en cascade).
  const animIndex = { current: 0 };

  // En cours (dès le premier jour) / terminée (heure de fin passée), heure de Paris.
  // Planning : statut du cours de CE jour (jour 1 terminé = « Terminée » même si la formation continue).
  const phaseOf = (s: SessionRow, dIso: string): SessionPhase => {
    if (s.status === 'brouillon' || !nowKey) return null;
    const { start, end } = effectiveDayTime(dIso, s.start_at, s.end_at, dayOverrides[s.id] || []);
    return dayPhase(dIso, start, end, nowKey);
  };

  // Ses propres sessions (ou remplacement ce jour-là) : mises en avant.
  const isMine = (s: SessionRow, dIso: string) =>
    Boolean(myTrainerId) && (dayTrainers[s.id]?.[dIso] ? dayTrainers[s.id][dIso].trainer_id === myTrainerId : s.trainer_id === myTrainerId);

  function card(s: SessionRow, dIso: string) {
    return (
      <SessionCard
        key={s.id}
        index={animIndex.current++}
        mine={isMine(s, dIso)}
        phase={phaseOf(s, dIso)}
        s={s}
        dIso={dIso}
        overrides={dayOverrides[s.id] || []}
        absence={absenceFor(absences, trainerOn(dayTrainers, s, dIso), dIso, dIso)}
        info={dayInfo[s.id]?.[dIso]}
        dossier={dossierBadge[s.id] || null}
        reserved={reservedSeats[s.id] || 0}
        pendingSeats={reservedPending[s.id] || 0}
        missingTitles={missingTitles[s.id] || 0}
        dfInfo={dfProgress[s.id] || null}
        poec={poecTitles[s.id] || null}
        by={createdBy[s.id] || null}
        external={externalOn(dayTrainers, s, dIso)}
        started={Boolean(nowKey) && s.start_at.slice(0, 16) <= nowKey}
        replacement={dayTrainers[s.id]?.[dIso]?.trainer_id ? trainers.find((t) => t.id === dayTrainers[s.id][dIso].trainer_id) || null : null}
      />
    );
  }

  // Toutes les sessions de la case (même filtrées) : sert à savoir si le créneau est déjà pris.
  function cellSessions(dIso: string, roomId: string) {
    return shown.filter((s) => colOf(s.room_id) === roomId && dayIsInRange(dIso, s.start_at, s.end_at) && !isOffDay(dayOverrides[s.id], dIso));
  }
  // Sessions et évènements de la case, dans l'ordre des horaires.
  function cellItems(dIso: string, roomId: string) {
    return [
      ...cellSessions(dIso, roomId).map((s) => ({ kind: 'session' as const, s, at: effectiveDayTime(dIso, s.start_at, s.end_at, dayOverrides[s.id] || []).start })),
      ...roomEventsOn(dIso, roomId).map((e) => ({ kind: 'event' as const, e, at: eventSlot(e).start })),
    ].sort((a, b) => a.at.localeCompare(b.at));
  }
  /** Évènement qui occupe une salle : carte dans la case, à ses horaires. */
  function roomEventCard(e: PlanningEvent, dIso: string) {
    const k = EVENT_KIND[e.kind];
    return (
      <button
        key={`ev-${e.id}`}
        type="button"
        className="room-event"
        style={{ ['--k' as any]: k?.color }}
        onClick={() => openDay(dIso)}
        title={`${k?.label || 'Évènement'} : ${e.title} · salle occupée ${eventTimeLabel(e).toLowerCase()}`}
      >
        <span className="room-event-top">
          <EventIcon kind={e.kind} /> {k?.label || 'Évènement'}
        </span>
        <span className="room-event-title">{e.title}</span>
        <small>
          <Clock size={11} aria-hidden /> {e.start_time ? eventTimeLabel(e) : 'Toute la journée'}
        </small>
      </button>
    );
  }
  // Salle occupée ce jour-là : on peut placer une session avant ou après ;
  // le « + » propose l'heure de fin de la dernière session du jour.
  function freeFrom(dIso: string, roomId: string): string | null {
    const ends = [
      ...sessions
        .filter((s) => s.room_id === roomId && dayIsInRange(dIso, s.start_at, s.end_at) && !isOffDay(dayOverrides[s.id], dIso))
        .map((s) => effectiveDayTime(dIso, s.start_at, s.end_at, dayOverrides[s.id] || []).end),
      ...roomEventsOn(dIso, roomId).map((e) => eventSlot(e).end),
    ];
    if (!ends.length) return null;
    return ends.sort()[ends.length - 1];
  }


  return (
    <section className="content">
      <header>
        <div>
          <p className="eyebrow">Planning</p>
          <h1>Planning des salles</h1>
          <p>Une couleur par formateur · la pastille indique le statut de la session.</p>
        </div>
        <div className="header-actions">
          <UsefulLinksButton links={usefulLinks} templateLinks={templateLinks} canEdit={canEdit} />
          {canEdit && (
            <>
            <button onClick={() => openEventForm(null, view === 'day' ? dayIso : todayIso)}>
              <CalendarPlus size={16} aria-hidden /> Évènement
            </button>
            <button className="primary" onClick={() => openForm({ start_date: view === 'day' ? dayIso : undefined })}>
              <Plus size={16} aria-hidden /> Nouvelle session
            </button>
            </>
          )}
        </div>
      </header>

      {mine}
      {alerts}

      <div className="toolbar" role="toolbar" aria-label="Navigation du planning">
        <div className="period">
          <button className="icon" onClick={() => step(-1)} aria-label="Période précédente"><ChevronLeft size={18} /></button>
          <strong aria-live="polite">{periodLabel}</strong>
          <button className="icon" onClick={() => step(1)} aria-label="Période suivante"><ChevronRight size={18} /></button>
          <button className="small" onClick={goToday}>Aujourd’hui</button>
          <label className="date-jump" title="Aller à une date">
            <CalendarDays size={17} aria-hidden />
            <span className="sr-only">Aller à une date</span>
            <input
              type="date"
              value={view === 'day' ? dayIso : view === 'week' ? isoDate(monday) : `${monthAnchorIso.slice(0, 7)}-01`}
              onClick={(e) => {
                try {
                  e.currentTarget.showPicker?.();
                } catch {}
              }}
              onChange={(e) => goToDate(e.target.value)}
            />
          </label>
        </div>
        <div className="toggle-group" role="group" aria-label="Vue">
          {(['day', 'week', 'month'] as const).map((v) => (
            <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v} onClick={() => switchView(v)}>
              {v === 'day' ? 'Jour' : v === 'week' ? 'Semaine' : 'Mois'}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <label className="search">
          <Search size={15} aria-hidden />
          <span className="sr-only">Rechercher</span>
          <input placeholder="Rechercher une formation…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <select aria-label="Filtrer par formateur" value={trainerFilter} onChange={(e) => setTrainerFilter(e.target.value)}>
          <option value="">Formateurs (tous)</option>
          {myTrainerId && <option value={myTrainerId}>Mes sessions</option>}
          <option value="none">Sans formateur</option>
          {trainers.map((t) => (
            <option key={t.id} value={t.id}>{t.full_name}</option>
          ))}
        </select>
        <select aria-label="Filtrer par statut" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Statuts (tous)</option>
          {SESSION_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
        {filtersActive && (
          <button
            className="small ghost"
            onClick={() => {
              setQuery('');
              setTrainerFilter('');
              setStatusFilter('');
            }}
          >
            <X size={14} aria-hidden /> Effacer
          </button>
        )}
      </div>

      {visibleTrainers.length > 0 && (
        <div className="trainer-legend" aria-label="Formateurs de la période">
          {visibleTrainers.map((t) => (
            <button
              key={t.id}
              type="button"
              className="trainer-chip"
              aria-pressed={trainerFilter === t.id}
              onClick={() => setTrainerFilter(trainerFilter === t.id ? '' : t.id)}
            >
              <span className="swatch" style={{ background: t.color || DEFAULT_TRAINER_COLOR }} aria-hidden />
              {t.full_name}
            </button>
          ))}
        </div>
      )}

      {message && (
        <div role="status" className={`alert ${message.isError ? 'alert-error' : 'alert-success'}`}>
          {message.text}
        </div>
      )}

      <PlanBrief
        sessions={shown}
        todayIso={todayIso}
        nowKey={nowKey}
        dayOverrides={dayOverrides}
        focusDay={view === 'day' ? dayIso : anchorIncludesToday ? todayIso : null}
        periodLabel={
          view === 'week'
            ? (() => {
                const w = Math.round((monday.getTime() - mondayOf(new Date(todayIso + 'T00:00:00Z')).getTime()) / (7 * 86400000));
                return w === 1 ? 'Semaine prochaine' : w === -1 ? 'Semaine dernière' : `Semaine ${weekRangeLabel(monday)}`;
              })()
            : monthLabel(monthAnchor)
        }
        shortcuts={finePointer ? <ShortcutsHelp open={helpOpen} setOpen={setHelpOpen} items={shortcutItems} /> : null}
      />
      <p className="swipe-hint">Glisse à gauche ou à droite pour changer de {view === 'day' ? 'jour' : view === 'week' ? 'semaine' : 'mois'}</p>
      <div ref={stageRef} className={`plan-stage${navPending ? ' plan-pending' : ''}${density === 'agenda' ? ' agenda-mode' : ''}`} aria-busy={navPending} {...swipe}>
      <div key={`${view}-${anchorIso}`} className={`plan-anim dir-${dir}`}>
      {(view === 'day' || view === 'week') && (
        <>
          <div className={`grid-scroll density-${density}`} ref={gridRef}>
            <div className="plan-grid" style={{ gridTemplateColumns: `${density === 'tight' ? '70px' : density === 'dense' ? '86px' : 'minmax(96px, 120px)'} repeat(${gridRooms.length || 1}, minmax(0, 1fr))` }}>
              <div className="plan-head corner">{view === 'day' ? 'Jour' : 'Jours'}</div>
              {gridRooms.map((r) => (
                <div className={`plan-head${r.is_holding ? ' holding' : ''}${isExternal(r) ? ' external' : ''}`} key={r.id}>
                  {r.is_holding ? (
                    <>
                      <Inbox size={13} aria-hidden style={{ verticalAlign: '-2px' }} /> À affecter
                      <small>Import Digiforma</small>
                    </>
                  ) : isExternal(r) ? (
                    <>
                      <span className="ext-tag"><Building2 size={11} aria-hidden /> INTRA</span>
                      {r.name}
                      <small>{r.location || 'Formation en entreprise'}</small>
                    </>
                  ) : (
                    <>
                      {r.name}
                      {(workshops.some((w) => w.room_id === r.id) || (r.template_ids?.length ?? 0) > 0) && (
                        <button
                          type="button"
                          className="workshop-btn small"
                          aria-label={`Voir les ateliers et formations de ${r.name}`}
                          title="Ateliers et formations réalisables"
                          onClick={() => {
                            setWorkshopRoom(r);
                            workshopRef.current?.showModal();
                          }}
                        >
                          <Wrench size={12} aria-hidden /> {workshops.filter((w) => w.room_id === r.id).length}
                        </button>
                      )}
                      <small>{r.location ? `${r.location} · ` : ''}{r.capacity} places{r.status === 'indisponible' ? ' · indisponible' : ''}</small>
                    </>
                  )}
                </div>
              ))}

              {dayRows.map((d) => {
                const isToday = d.iso === todayIso;
                return (
                  <div key={d.iso} style={{ display: 'contents' }}>
                    <div className={`plan-day-label${isToday ? ' today' : ''}${isClosedHoliday(d.iso) ? ' holiday' : ''}`}>
                      {view === 'day' ? weekdayName(d.iso) : d.full}
                      <small>{view === 'day' ? `${d.iso.split('-').reverse().join('/')}${isToday ? ' · aujourd’hui' : ''}` : d.dateLabel}</small>
                      <HolidayTag day={d.iso} />
                      <DayChips events={sideEventsOn(d.iso)} absentCount={absentOn(d.iso).length} onOpen={() => openDay(d.iso)} />
                    </div>
                    {gridRooms.map((r) => (
                      <div className={`plan-cell${isToday ? ' today' : ''}${r.is_holding ? ' holding' : ''}${isExternal(r) ? ' external' : ''}${isClosedHoliday(d.iso) ? ' holiday' : ''}`} key={r.id}>
                        {cellItems(d.iso, r.id).map((it) => (it.kind === 'event' ? roomEventCard(it.e, d.iso) : card(it.s, d.iso)))}
                        {canEdit && !r.is_holding && !isExternal(r) && !isClosedHoliday(d.iso) && (() => {
                          const after = freeFrom(d.iso, r.id);
                          return (
                            <button
                              type="button"
                              className={`cell-add${after ? ' after' : ''}`}
                              aria-label={`Ajouter une session : ${r.name}, ${d.full} ${d.dateLabel}${after ? `, à partir de ${after.replace(':', 'h')}` : ''}`}
                              title={after ? `Ajouter une session avant ou après (proposée à ${after.replace(':', 'h')})` : 'Ajouter une session'}
                              onClick={() => openForm({ room_id: r.id, start_date: d.iso, end_date: d.iso, ...(after && after < '20:00' ? { start_time: after } : {}) })}
                            >
                              <Plus size={14} aria-hidden />
                              {after && <span className="cell-add-txt">{after.replace(':', 'h')}</span>}
                            </button>
                          );
                        })()}
                      </div>
                    ))}
                  </div>
                );
              })}

              {gridRooms.length === 0 && (
                <div className="plan-cell" style={{ gridColumn: '2 / -1' }}>
                  Aucune salle enregistrée : <Link href="/salles">ajoutes-en une</Link>.
                </div>
              )}
            </div>
          </div>

          {/* Téléphone : agenda jour par jour (la grille par salle est trop large). */}
          <div className="plan-agenda">
            {dayRows.map((d) => {
              const isToday = d.iso === todayIso;
              const items = gridRooms
                .flatMap((r) => cellSessions(d.iso, r.id).map((s) => ({ s, r })))
                .sort((a, b) => Number(isMine(b.s, d.iso)) - Number(isMine(a.s, d.iso)));
              const roomEvents = gridRooms.flatMap((r) => roomEventsOn(d.iso, r.id).map((e) => ({ e, r })));
              // Semaine en cours : les jours passés sont repliés (on arrive sur aujourd'hui).
              if (view === 'week' && d.iso < todayIso) {
                return (
                  <details key={d.iso} className="agenda-day past">
                    <summary>
                      <strong>{`${d.full} ${d.dateLabel}`}</strong>
                      <span className="hint">{items.length ? `${items.length} session${items.length > 1 ? 's' : ''} · passé` : 'Aucune session'}</span>
                    </summary>
                    {items.map(({ s, r }) => (
                      <div key={s.id} className="agenda-item">
                        <span className="agenda-room">{r.is_holding ? 'À affecter' : isExternal(r) ? `INTRA · ${r.name}` : r.name}</span>
                        {card(s, d.iso)}
                      </div>
                    ))}
                  </details>
                );
              }
              return (
                <section key={d.iso} className={`agenda-day${isToday ? ' today' : ''}`}>
                  <header>
                    <span>
                      <strong>{view === 'day' ? fullDateLabel(dayAnchor) : `${d.full} ${d.dateLabel}`}</strong>
                      {isToday && <span className="agenda-today">Aujourd’hui</span>}
                      <HolidayTag day={d.iso} />
                    </span>
                    <DayChips events={sideEventsOn(d.iso)} absentCount={absentOn(d.iso).length} onOpen={() => openDay(d.iso)} />
                  </header>
                  {roomEvents.map(({ e, r }) => (
                    <div key={e.id} className="agenda-item">
                      <span className="agenda-room">{r.name}</span>
                      {roomEventCard(e, d.iso)}
                    </div>
                  ))}
                  {items.length ? (
                    items.map(({ s, r }) => (
                      <div key={s.id} className="agenda-item">
                        <span className="agenda-room">{r.is_holding ? 'À affecter' : isExternal(r) ? `INTRA · ${r.name}` : r.name}</span>
                        {card(s, d.iso)}
                      </div>
                    ))
                  ) : roomEvents.length ? null : (
                    <p className="agenda-empty">Aucune session</p>
                  )}
                  {canEdit && (
                    <button type="button" className="small ghost agenda-add" onClick={() => openForm({ start_date: d.iso, end_date: d.iso })}>
                      <Plus size={14} aria-hidden /> Session ce jour
                    </button>
                  )}
                </section>
              );
            })}
          </div>
        </>
      )}

      {view === 'month' && (
        <>
          <div className={`month-head${monthSaturday ? ' with-sat' : ''}`}>
            {monthDayLabels.map((d) => (
              <div className="month-day-label" key={d}>{d}</div>
            ))}
          </div>
          {weeks.map((week, wi) => (
            <div className={`month-grid${monthSaturday ? ' with-sat' : ''}`} key={wi}>
              {week.map((day) => {
                const dIso = isoDate(day);
                const daySessions = shown.filter((s) => dayIsInRange(dIso, s.start_at, s.end_at) && !isOffDay(dayOverrides[s.id], dIso));
                const muted = !isSameMonth(day, monthAnchor);
                return (
                  <div
                    className={`month-cell${muted ? ' muted' : ''}${dIso === todayIso ? ' today' : ''}${isClosedHoliday(dIso) ? ' holiday' : ''}${daySessions.length === 0 && !eventsOn(dIso).length && !absentOn(dIso).length ? ' empty-day' : ''}`}
                    key={dIso}
                  >
                    <span className="month-cell-head">
                      <span className="date-num">{fullDateLabel(day).split(' ').slice(0, 2).join(' ')}</span>
                      <HolidayTag day={dIso} compact />
                      <DayChips compact events={eventsOn(dIso)} absentCount={absentOn(dIso).length} onOpen={() => openDay(dIso)} />
                    </span>
                    {daySessions.map((s) => {
                      const room = one(s.rooms)?.name || '-';
                      const repl = dayTrainers[s.id]?.[dIso]?.trainer_id ? trainers.find((t) => t.id === dayTrainers[s.id][dIso].trainer_id) : null;
                      const ext = externalOn(dayTrainers, s, dIso);
                      const trainer = ext ? `Certificateur externe : ${ext}` : repl ? `${repl.full_name} (remplaçant)` : one(s.trainers)?.full_name;
                      const count = validatedCount(s) + (reservedSeats[s.id] || 0);
                      return (
                        <Link
                          key={s.id}
                          href={`/sessions/${s.id}`}
                          className={`month-chip${phaseOf(s, dIso) === 'terminee' ? ' ended' : ''}`}
                          style={{ ['--c' as any]: repl ? repl.color || DEFAULT_TRAINER_COLOR : colorOf(s), ['--i' as any]: Math.min(animIndex.current++, 24) }}
                          title={`${s.title} (${SESSION_STATUS_LABEL[s.status]})${poecTitles[s.id] ? ` · ${poecTitles[s.id]}` : ''}${createdBy[s.id] ? ` · session créée par ${createdBy[s.id]}` : ''}`}
                        >
                          <span className="chip-top">
                            <span className={`dot ${phaseOf(s, dIso) || s.status}`} aria-label={phaseOf(s, dIso) ? PHASE_LABEL[phaseOf(s, dIso)!] : SESSION_STATUS_LABEL[s.status]} />
                            <span className="chip-room">{s.title}</span>
                            {phaseOf(s, dIso) && <span className={`chip-phase ${phaseOf(s, dIso)}`}>{PHASE_LABEL[phaseOf(s, dIso)!]}</span>}
                            {poecTitles[s.id] && <span className="chip-poec" title={`Parcours : ${poecTitles[s.id]}`}>{poecTitles[s.id].startsWith('POEC · ') ? 'POEC' : poecTitles[s.id].length > 14 ? `${poecTitles[s.id].slice(0, 13)}…` : poecTitles[s.id]}</span>}
                            {dossierBadge[s.id] && (
                              <span className={`chip-dossier ${dossierBadge[s.id].kind}`} title={dossierBadgeLabel(dossierBadge[s.id])}>
                                <DossierIcon badge={dossierBadge[s.id]} label={dossierBadgeLabel(dossierBadge[s.id])} />
                                {dossierBadge[s.id].n ? <b>{dossierBadge[s.id].n}</b> : null}
                              </span>
                            )}
                          </span>
                          <span className="chip-trainer">
                            {room}{trainer ? ` · ${trainer}` : ''} · {count}{s.max_trainees != null ? `/${s.max_trainees}` : ''}
                            {!(nowKey && s.start_at.slice(0, 16) <= nowKey) && waitingCount(s) + (reservedPending[s.id] || 0) > 0 && <b className="chip-waiting" title="Stagiaires et places d’entreprise en attente"> · {waitingCount(s) + (reservedPending[s.id] || 0)} en attente</b>}
                            {(missingTitles[s.id] || 0) > 0 && <b className="chip-titles" title="Titres d’habilitation demandés (recyclage) pas encore fournis"> · ⚠ {missingTitles[s.id]} titre{missingTitles[s.id] > 1 ? 's' : ''}</b>}
                          </span>
                          {createdBy[s.id] && <span className="chip-by">Créée par {createdBy[s.id]}</span>}
                        </Link>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          ))}
        </>
      )}
      </div>
      </div>

      <p className="legend">
        {SESSION_STATUSES.map((s) => (
          <span className="legend-item" key={s.value}><StatusPill status={s.value} /></span>
        ))}
        <span className="legend-item"><StatusPill status="" phase="en-cours" /></span>
        <span className="legend-item"><StatusPill status="" phase="terminee" /></span>
        <span className="legend-item"><CornerDownRight size={13} aria-hidden /> suite d’une formation sur plusieurs jours</span>
      </p>

      {canEdit && toAssign.length > 0 && <ToAssignSection autoPlace={autoPlace} items={toAssign} week={toAssignWeek} programs={toAssignPrograms} rooms={rooms.filter((r) => !r.is_holding && r.status !== 'exterieur').map((r) => ({ id: r.id, name: r.name }))} trainers={trainers.filter((t) => (t.status || 'actif') !== 'inactif').map((t) => ({ id: t.id, name: t.full_name }))} catalog={templates.map((t: any) => ({ id: t.id, title: t.title, category: t.category ?? null, duration_hours: Number(t.duration_hours) || 0 }))} />}

      {canEdit && (
        <dialog
          ref={dialogRef}
          className="modal wiz-modal"
          aria-labelledby="new-session-title"
          onClose={() => {
            setWizardOpen(false);
            // Session créée : sa fiche s'ouvre toujours pour vérifier.
            if (createdId.current) window.location.assign(`/sessions/${createdId.current}?nouvelle=1`);
            else router.refresh();
          }}
        >
          <SessionWizard
            key={formKey}
            open={wizardOpen}
            rooms={rooms}
            trainers={trainers}
            templates={templates}
            absences={absences}
            defaults={formDefaults}
            onClose={() => dialogRef.current?.close()}
            onCreated={(id) => {
              createdId.current = id;
              // Prévision positionnée : elle passe en « positionnée » dans le prévisionnel.
              if (forecastId.current) {
                const fid = forecastId.current;
                forecastId.current = null;
                markForecastPlaced(fid, id);
              }
            }}
          />
        </dialog>
      )}
      <dialog ref={eventRef} className="modal" aria-label="Évènements" onClose={() => setEventPanel(null)}>
        {eventPanel?.mode === 'day' && (
          <DayDetails
            day={eventPanel.day}
            events={eventsOn(eventPanel.day)}
            absences={absentOn(eventPanel.day)}
            trainers={trainers}
            canEdit={canEdit}
            onEdit={(e) => openEventForm(e)}
            onAdd={() => openEventForm(null, eventPanel.day)}
            onClose={() => eventRef.current?.close()}
          />
        )}
        {eventPanel?.mode === 'form' && (
          <EventForm
            key={eventPanel.event?.id || `new-${eventPanel.day}`}
            event={eventPanel.event}
            defaultDay={eventPanel.day}
            trainers={trainers}
            employees={employees}
            intra={canEdit ? { trainers: trainers as any, templates, absences, companies } : null}
            roomNames={rooms.filter((r: any) => !r.is_holding).map((r) => r.name)}
            onDone={() => {
              eventRef.current?.close();
              setMessage({ text: 'Évènement enregistré.', isError: false });
            }}
            onCancel={() => eventRef.current?.close()}
          />
        )}
      </dialog>

      <dialog ref={workshopRef} className="modal" aria-labelledby="workshop-title" onClose={() => setWorkshopRoom(null)}>
        <div className="modal-head">
          <h2 id="workshop-title"><Wrench size={17} aria-hidden style={{ verticalAlign: '-3px' }} /> {workshopRoom?.name}</h2>
          <button className="icon ghost" onClick={() => workshopRef.current?.close()} aria-label="Fermer"><X size={18} /></button>
        </div>
        <div className="modal-body" style={{ paddingBottom: 18 }}>
          <h3 className="sub-heading" style={{ marginTop: 0 }}>Ateliers</h3>
          <div className="check-grid">
            {workshops.filter((w) => w.room_id === workshopRoom?.id).map((w) => (
              <span key={w.id} className="workshop-chip" style={{ paddingRight: 12 }}>{w.name}</span>
            ))}
            {!workshops.some((w) => w.room_id === workshopRoom?.id) && <span className="hint">Aucun atelier.</span>}
          </div>
          <h3 className="sub-heading">Formations réalisables</h3>
          <div className="check-grid">
            {(workshopRoom?.template_ids?.length ?? 0) === 0 ? (
              <span className="hint">Aucune formation indiquée.</span>
            ) : (
              templates
                .filter((t) => workshopRoom?.template_ids?.includes(t.id))
                .map((t) => (
                  <span key={t.id} className="badge brouillon">{t.title}</span>
                ))
            )}
          </div>
        </div>
      </dialog>
    </section>
  );
}

function DossierIcon({ badge, label }: { badge: DossierBadge; label?: string }) {
  const props = { size: 11, 'aria-hidden': label ? undefined : true, 'aria-label': label } as const;
  const k = badge.kind;
  if (k === 'complet') return <FolderCheck {...props} />;
  if (k === 'formateur') return <ClipboardCheck {...props} />;
  if (k === 'digiforma') return <Link2 {...props} />;
  if (k === 'a-remplir' || k === 'attente-formateur' || k === 'bureau') return <FileClock {...props} />;
  if (k === 'en-attente') return <Hourglass {...props} />;
  return <Receipt {...props} />;
}

/**
 * Suivi constant au-dessus du planning : le jour affiché (vue Jour) ou
 * aujourd'hui, avec « Aujourd'hui / Demain / Hier / jeudi 23 oct. » ;
 * sinon le total de la semaine ou du mois affiché.
 */
function PlanBrief({
  sessions,
  todayIso,
  nowKey,
  dayOverrides,
  focusDay,
  periodLabel,
  shortcuts,
}: {
  shortcuts?: React.ReactNode;
  sessions: SessionRow[];
  todayIso: string;
  nowKey: string;
  dayOverrides: Record<string, DayOverride[]>;
  /** Jour suivi (null : résumé de la période). */
  focusDay: string | null;
  periodLabel: string;
}) {
  if (!nowKey) return null;
  const now = nowKey.slice(11, 16);
  const active = sessions.filter((s) => s.status !== 'brouillon');
  const plural = (n: number) => `${n} formation${n > 1 ? 's' : ''}`;

  if (!focusDay) {
    return (
      <div className="plan-brief" aria-live="polite">
        <span><span className="brief-when">{periodLabel}</span> : <strong>{plural(active.length)}</strong></span>
        {shortcuts}
      </div>
    );
  }

  const diff = Math.round((new Date(focusDay + 'T00:00:00Z').getTime() - new Date(todayIso + 'T00:00:00Z').getTime()) / 86400000);
  const when =
    diff === 0
      ? 'Aujourd’hui'
      : diff === 1
        ? 'Demain'
        : diff === -1
          ? 'Hier'
          : new Date(focusDay + 'T00:00:00Z').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const items = active
    .filter((s) => dayIsInRange(focusDay, s.start_at, s.end_at) && !isOffDay(dayOverrides[s.id], focusDay))
    .map((s) => ({ s, ...effectiveDayTime(focusDay, s.start_at, s.end_at, dayOverrides[s.id] || []) }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

  let extra: React.ReactNode = null;
  if (diff === 0) {
    const live = items.filter((x) => x.start <= now && now < x.end);
    const next = items.find((x) => x.start > now);
    const done = items.filter((x) => x.end <= now).length;
    const mins = next ? toMin(next.start) - toMin(now) : 0;
    extra = (
      <>
        {live.length > 0 && <span className="live"><i aria-hidden /> {live.length} en cours</span>}
        {next && <span className={mins <= 60 ? 'soon' : ''}>Prochaine : {next.s.title} {mins < 60 ? `dans ${mins} min` : `à ${next.start.replace(':', 'h')}`}</span>}
        {done > 0 && <span>{done} terminée{done > 1 ? 's' : ''}</span>}
      </>
    );
  } else if (diff > 0 && items.length) {
    extra = <span>Première à {items[0].start.replace(':', 'h')} : {items[0].s.title}</span>;
  } else if (diff < 0 && items.length) {
    extra = <span>Terminée{items.length > 1 ? 's' : ''}</span>;
  }

  return (
    <div className="plan-brief" aria-live="polite">
      <span><span className="brief-when">{when}</span> : <strong>{plural(items.length)}</strong></span>
      {extra}
      {shortcuts}
    </div>
  );
}

type Shortcut = { keys: string[]; label: string; match: (e: KeyboardEvent) => boolean; run: () => void };

/** Bouton « Raccourcis » : liste claire des touches ; un clic sur une ligne fait l'action. */
function ShortcutsHelp({ open, setOpen, items }: { open: boolean; setOpen: (v: boolean) => void; items: Shortcut[] }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, setOpen]);
  return (
    <span className="shortcuts" ref={ref}>
      <button type="button" className="small ghost shortcuts-btn" aria-expanded={open} onClick={() => setOpen(!open)} title="Raccourcis clavier (touche ?)">
        <Keyboard size={14} aria-hidden /> Raccourcis
      </button>
      {open && (
        <span className="shortcuts-pop" role="menu" aria-label="Raccourcis clavier">
          {items.map((s) => (
            <button
              type="button"
              role="menuitem"
              key={s.label}
              onClick={() => {
                setOpen(false);
                s.run();
              }}
            >
              <span className="shortcut-keys">{s.keys.map((k) => <kbd key={k}>{k}</kbd>)}</span>
              {s.label}
            </button>
          ))}
          <span className="shortcuts-foot">Touche <kbd>?</kbd> pour afficher cette liste</span>
        </span>
      )}
    </span>
  );
}

/** « Mercredi » à partir de « 2026-10-21 ». */
function weekdayName(iso: string) {
  const n = new Date(iso + 'T00:00:00Z').toLocaleDateString('fr-FR', { weekday: 'long', timeZone: 'UTC' });
  return n.charAt(0).toUpperCase() + n.slice(1);
}

/** Jour férié sur le planning (CF Congés) : non travaillé, ou travaillé sur décision de la direction. */
function HolidayTag({ day, compact = false }: { day: string; compact?: boolean }) {
  const h = holidayOn(day);
  if (!h) return null;
  const w = new Date(day + 'T00:00:00Z').getUTCDay();
  if (w === 0 || w === 6) return null;
  return (
    <span className={`holiday-tag${h.worked ? ' worked' : ''}`} title={h.worked ? `${h.label} : jour férié travaillé (décision de la direction dans CF Congés)` : `${h.label} : jour férié, pas de formation (sessions décalées au jour ouvré suivant)`}>
      {compact ? (h.worked ? 'Férié travaillé' : 'Férié') : h.worked ? `${h.label} · travaillé` : `Férié · ${h.label}`}
    </span>
  );
}

export type ToAssign = {
  kind: 'module' | 'session';
  /** Clé du module Digiforma, ou id de la session déjà créée. */
  id: string;
  title: string;
  /** Session Digiforma du module. */
  parent: string | null;
  start_at: string;
  end_at: string;
  /** Stagiaires réels (sans les fictifs ni la corbeille). */
  trainees: number;
  people: { key: string; name: string; waiting?: boolean }[];
  /** Stagiaires fictifs (« Apprenant A ») ou mis à la corbeille. */
  fake: { key: string; name: string }[];
  /** Parcours de la plateforme (POEC, GEIQ, personnalisé) de ces stagiaires. */
  program: { id: string; title: string } | null;
  /** Déjà sur le planning (raison) : non proposé. */
  covered: string | null;
  /** Retiré à la main de la liste (peut être remis). */
  dismissed?: boolean;
  /** Module d'un GEIQ (parcours GEIQ, ou session Digiforma GEIQ). */
  geiq?: boolean;
  /** Formation du catalogue reconnue d'après le nom du module. */
  match: CatalogMatch | null;
  /** Salle et intervenant indiqués sur Digiforma (repris en plaçant le module). */
  place?: string | null;
  /** Salle / formateur Digiforma reconnus sur la plateforme (proposés dans la fenêtre « Placer »). */
  roomId?: string | null;
  trainerId?: string | null;
  /** Plusieurs modules de la même session Digiforma cette semaine : placés en une session à modules. */
  modules?: { name: string; start_at: string; end_at: string; trainees: number }[];
  /** Clés des modules Digiforma regroupés dans cette carte. */
  keys?: string[];
};

/**
 * Digiforma : modules de la semaine à placer (une session Digiforma peut
 * durer un an, seuls les modules de la semaine se placent), sans doublon :
 * ce qui est déjà sur le planning (même stagiaires, parcours déjà posé) est
 * masqué ; stagiaires fictifs et mis de côté : à la corbeille.
 */
export function ToAssignSection({
  items,
  catalog,
  programs = [],
  week,
  rooms = [],
  trainers = [],
  autoPlace = null,
}: {
  autoPlace?: { key: string; roomId: string | null; trainerId: string | null } | null;
  items: ToAssign[];
  catalog: { id: string; title: string; category: string | null; duration_hours: number }[];
  programs?: { id: string; title: string }[];
  week: string | null;
  /** Salles et formateurs proposés dans la fenêtre « Placer ». */
  rooms?: { id: string; name: string }[];
  trainers?: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Choix par module : formation du catalogue (par défaut celle reconnue) et parcours (par défaut celui détecté).
  const d = (iso: string) => new Date(iso.slice(0, 10) + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
  const h = (iso: string) => iso.slice(11, 16).replace(':', 'h');
  const open = items.filter((i) => !i.covered);
  const done = items.filter((i) => i.covered);
  const tplOf = (s: ToAssign) => s.match?.templateId ?? '';

  const run = async (key: string, fn: () => Promise<{ ok: boolean; error?: string; sessionId?: string }>, after?: (r: any) => void) => {
    setBusy(key);
    setError(null);
    const r = await fn();
    setBusy(null);
    if (!r.ok) setError(r.error || 'Action impossible.');
    else if (after) after(r);
    else router.refresh();
  };
  // « Placer » : fenêtre pour vérifier formation, parcours, salle et formateur avant de créer la session.
  const [placing, setPlacing] = useState<ToAssign | null>(null);
  // Depuis le prévisionnel : la session Digiforma choisie s'ouvre, avec la salle et le formateur retenus.
  useEffect(() => {
    if (!autoPlace) return;
    const it = items.find((i) => !i.covered && (i.id === autoPlace.key || i.keys?.includes(autoPlace.key)));
    if (it) setPlacing({ ...it, roomId: autoPlace.roomId || it.roomId, trainerId: autoPlace.trainerId || it.trainerId });
    const p = new URLSearchParams(window.location.search);
    ['placer', 'salle', 'formateur'].forEach((k) => p.delete(k));
    router.replace(p.size ? `/?${p}` : '/', { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPlace?.key]);
  // Assistant en 4 étapes : formation, session, documents, récapitulatif.
  const openPlace = (s: ToAssign) => setPlacing(s);
  const place = (s: ToAssign) => openPlace(s);
  const dismiss = (key: string, on: boolean) => run(key, async () => (await import('@/app/digiforma/actions')).dismissDigiformaModule(key, on));
  const removeSession = async (s: ToAssign) => {
    if (!(await askConfirm(`Supprimer la session « ${s.title} » ? Elle ne sera pas recréée par la synchronisation.`, { danger: true }))) return;
    run(s.id, async () => (await import('@/app/digiforma/actions')).deleteDigiformaSession(s.id));
  };

  return (
    <section className="panel to-assign" aria-labelledby="to-assign-title">
      <div className="to-assign-head">
        <h2 id="to-assign-title">
          <Inbox size={17} aria-hidden /> Modules Digiforma à placer{week ? ` · ${weekLabel(week)}` : ''}
          <span className="to-assign-count">{open.length}</span>
        </h2>
        <p className="hint">
          Modules des sessions en cours sur Digiforma qui ont lieu cette semaine, avec leurs vrais stagiaires. Déjà posés, sans stagiaire, stages et retirés : en bas.
        </p>
      </div>
      {error && <div role="alert" className="alert alert-error">{error}</div>}
      {open.length === 0 && <p className="empty" style={{ margin: 0 }}>Rien à placer cette semaine : tout est déjà sur le planning.</p>}
      {weekGroups(open, week).map((g) => (
        <div key={g.monday} className="to-assign-week">
          {!week && <h3 className="to-assign-week-title">{weekLabel(g.monday)}</h3>}
          <ul className="to-assign-grid">
            {g.items.map((s) => {
              const isModule = s.kind === 'module';
              const tplId = tplOf(s);
              const tpl = catalog.find((t) => t.id === tplId) || null;
              // Parcours (GEIQ…) sans nom de module sur Digiforma : à signaler (pas une formation simple).
              const unnamed = isModule && (!s.parent || s.title === s.parent) && (Boolean(s.program) || /geiq|poec|parcours|alternance/i.test(s.title));
              // Nom Digiforma d'origine ; la formation du catalogue se choisit dans l'assistant « Placer ».
              const title = s.title;
              const origin = isModule ? (s.parent && s.parent !== s.title ? s.parent : '') : '';
              const waiting = s.people.filter((p) => p.waiting).length;
              return (
                <li key={s.kind + s.id} className={`ta-card${isModule ? '' : ' is-session'}`}>
                  <div className="ta-top">
                    <strong className="ta-title">
                      {s.geiq && <span className="ta-geiq" title="Module suivi par des alternants GEIQ">GEIQ</span>}
                      {title}
                    </strong>
                    {isModule && tpl && (
                      <span className={`to-assign-flag ${s.match?.confidence || 'none'}`} title={`Formation du catalogue la plus proche : ${tpl.title}`}>
                        {s.match?.confidence === 'sure' ? 'Reconnue' : 'À vérifier'}
                      </span>
                    )}
                  </div>
                  {origin && <small className="ta-origin">Session Digiforma : {origin}</small>}
                  {isModule && tpl && <small className="ta-origin">Formation proche : {tpl.title}</small>}
                  {unnamed && <small className="ta-note">Module non nommé sur Digiforma : la formation se choisit en cliquant sur « Placer ».</small>}
                  {s.place && <small className="ta-place">Sur Digiforma : {s.place}</small>}
                  {s.modules && s.modules.length > 1 && (
                    <span className="ta-modules" aria-label="Modules de la session">
                      {s.modules.map((mo, i) => (
                        <span key={i} className="ta-module">
                          <b>{mo.name}</b> {d(mo.start_at)}{mo.start_at.slice(0, 10) !== mo.end_at.slice(0, 10) ? ` → ${d(mo.end_at)}` : ''} · {h(mo.start_at)}–{h(mo.end_at)} · {mo.trainees} stag.
                        </span>
                      ))}
                      <small className="hint">Une seule session avec ces modules ; chaque stagiaire est inscrit à ses modules.</small>
                    </span>
                  )}
                  <small className="ta-when">
                    {d(s.start_at)}{s.start_at.slice(0, 10) !== s.end_at.slice(0, 10) ? ` → ${d(s.end_at)}` : ''} · {h(s.start_at)}–{h(s.end_at)} · {s.trainees} stagiaire{s.trainees > 1 ? 's' : ''}
                    {waiting > 0 && <b className="ta-waiting"> · {waiting} indécis</b>}
                  </small>
                  {s.people.length > 0 && (
                    <span className="to-assign-people">
                      {s.people.map((p) => (
                        <span key={p.key} className={`to-assign-person${p.waiting ? ' waiting' : ''}`} title={p.waiting ? 'Inscription indécise sur Digiforma : sera en attente' : undefined}>{p.name}</span>
                      ))}
                    </span>
                  )}
                  {s.fake.length > 0 && <small className="to-assign-fake">{s.fake.length} ignoré{s.fake.length > 1 ? 's' : ''} : {s.fake.map((p) => p.name).join(', ')}</small>}

                  <div className="ta-foot">
                    <div className="ta-actions">
                      {isModule ? (
                        <>
                          <button type="button" className="small ghost" disabled={!!busy} title="Introuvable ou inutile : retirer de la liste" onClick={() => dismiss(s.id, true)}>Retirer</button>
                          <button type="button" className="small primary" disabled={busy === s.id} onClick={() => place(s)}>
                            {busy === s.id ? 'Création…' : <>Placer <ChevronRight size={14} aria-hidden /></>}
                          </button>
                        </>
                      ) : (
                        <>
                          <button type="button" className="small ghost danger" disabled={!!busy} onClick={() => removeSession(s)}><Trash2 size={13} aria-hidden /> Supprimer</button>
                          <Link href={`/sessions/${s.id}`} className="btn small primary">Choisir la salle <ChevronRight size={14} aria-hidden /></Link>
                        </>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {done.length > 0 && (
        <details className="to-assign-more">
          <summary>Non proposés ({done.length}) : déjà sur le planning, sans stagiaire, stage ou retirés</summary>
          <ul>
            {done.map((s) => (
              <li key={s.id}>
                <span>
                  <strong>{s.title}</strong> <span className="hint">{d(s.start_at)} · {s.covered}</span>
                </span>
                {s.dismissed && (
                  <button type="button" className="small ghost" disabled={!!busy} onClick={() => dismiss(s.id, false)}>Remettre</button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {placing && (
        <PlaceWizard
          key={placing.id}
          item={placing}
          catalog={catalog}
          rooms={rooms}
          trainers={trainers}
          programs={programs}
          onClose={() => setPlacing(null)}
        />
      )}
    </section>
  );
}

/** Lundi (AAAA-MM-JJ) de la semaine d'une date. */
function mondayIso(iso: string) {
  const d = new Date(iso.slice(0, 10) + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
/** « Semaine du 9 au 15 novembre ». */
function weekLabel(monday: string) {
  const a = new Date(monday + 'T12:00:00Z');
  const b = new Date(a.getTime() + 6 * 86400000);
  const f = (d: Date, month: boolean) => d.toLocaleDateString('fr-FR', { day: 'numeric', ...(month ? { month: 'long' } : {}), timeZone: 'UTC' });
  return `Semaine du ${f(a, a.getUTCMonth() !== b.getUTCMonth())} au ${f(b, true)}`;
}
/** Modules regroupés par semaine de début (une seule semaine en vue semaine / jour). */
function weekGroups(items: ToAssign[], week: string | null) {
  if (week) return [{ monday: week, items }];
  const map = new Map<string, ToAssign[]>();
  for (const it of items) {
    const k = mondayIso(it.start_at);
    map.set(k, [...(map.get(k) || []), it]);
  }
  return [...map].sort(([a], [b]) => a.localeCompare(b)).map(([monday, list]) => ({ monday, items: list }));
}
