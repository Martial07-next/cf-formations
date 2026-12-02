import { endBilledPrograms } from '@/lib/program-billing';
import { type AiprInfo } from '@/components/dossier/aipr-editor';
import { isAipr, type AiprData } from '@/lib/aipr';
import { Suspense } from 'react';
import { ClosurePanel } from '@/components/closure-panel';
import { BackLink } from '@/components/back-link';
import { SessionStatus } from '@/components/session-status';
import { withoutSessionOnly } from '@/lib/template-edit';
import { PapersCarousel } from '@/components/papers-carousel';
import { SessionDeparts } from '@/components/departs/session-departs';
import { DEPART_SELECT, departureAllowed, type EarlyDeparture } from '@/lib/departs';
import { readDfLinks, dfDoneMap, sameDfUrl, isDfNone } from '@/lib/digiforma-links';
import { createClient, getCurrentProfile, canManage } from '@/lib/supabase/server';
import { loadStaff } from '@/lib/tracking';
import { SessionTrackingBar, SessionHistory, type TraineeTracking } from '@/components/tracking/session-tracking';
import { SessionAutorisations } from '@/components/autorisations/session-autorisations';
import { loadAuthorizations } from '@/lib/autorisations-server';
import { sessionKinds } from '@/lib/autorisations';
import { firstDayOpen, sessionStarted, parisNowKey } from '@/lib/session-lock';
import { SessionBilling } from '@/components/billing/session-billing';
import { INVOICE_SELECT, type Invoice } from '@/lib/billing';
import { builtinActive, customDocs as customDocsOf } from '@/lib/documents';
import { loadDocs, loadDocSignatures } from '@/lib/documents-server';
import { SessionLoans } from '@/components/vetements/loans-panel';
import { LOAN_SELECT, loanStatus, type ClothingLoan } from '@/lib/vetements';
import { canEditStartTimes } from '@/lib/roles';
import { SessionDetailView } from '@/components/session-detail';
import { compareRooms, trainingPlace, buildingAddress, streetAddress } from '@/lib/buildings';
import { appreciationRequired, codificationOf } from '@/lib/appreciation';
import { perimetreOf } from '@/lib/perimetres';
import { loadAvis } from '@/lib/avis-server';
import { formatSessionPeriod, sessionHours, formatHours, weekdaysBetween, dayHours, dayModuleName } from '@/lib/week';
import { countDays } from '@/lib/schedule';
import { isClosedHoliday } from '@/lib/holidays';
import { habEnabled, habSuggested } from '@/lib/habilitation';
import { GRIDS, gridRequired } from '@/lib/irve-grid';
import { REUSSITE_SIGNATAIRE, reussiteModels, reussiteModules } from '@/lib/reussite';
import { SESSION_STATUS_LABEL } from '@/lib/status';
import { DEFAULT_TRAINER_COLOR } from '@/lib/colors';
import Link from 'next/link';
import { JumpButton } from '@/components/jump-button';
import { notFound } from 'next/navigation';
import { CalendarOff, Pencil, UserPlus } from 'lucide-react';
import { DossierPanel } from '@/components/dossier/dossier-panel';
import { loadDayTrainers } from '@/lib/day-trainers';
import { loadReservations } from '@/lib/reservations';
import { sessionSlots, expectedOn, slotKey } from '@/lib/dossier';

// Les imports de gros fichiers (plusieurs milliers de lignes) passent par les actions de cette page.
export const maxDuration = 60;

function one<T>(v: T | T[] | null | undefined): T | null {
  if (!v) return null;
  return Array.isArray(v) ? v[0] ?? null : v;
}

/** Tout l'annuaire des stagiaires (l'API renvoie 1000 lignes maximum par requête). */
async function allTraineesOf(supabase: Awaited<ReturnType<typeof createClient>>) {
  const out: any[] = [];
  // Sans les fiches à la corbeille (migration 60), si elle est faite.
  let trash = true;
  for (let from = 0; from < 20000; from += 1000) {
    const base = () => supabase.from('trainees').select('id, full_name, email, company').order('full_name').range(from, from + 999);
    let { data, error } = trash ? await base().is('trashed_at', null) : await base();
    if (error && trash) {
      trash = false;
      ({ data, error } = await base());
    }
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export default async function SessionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ nouvelle?: string; jour?: string; cloture?: string }>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const isNew = sp.nouvelle === '1';
  // Ouvert depuis un jour du planning : ce jour est mis en évidence (formateur par jour).
  const focusDay = sp.jour && /^\d{4}-\d{2}-\d{2}$/.test(sp.jour) ? sp.jour : null;
  const supabase = await createClient();
  const profile = await getCurrentProfile();
  const editable = canManage(profile?.role);

  const [{ data: session }, { data: rooms }, { data: trainers }, { data: allTrainees }, { data: links }, { data: dayRows }] =
    await Promise.all([
      supabase
        .from('sessions')
        .select(
          'id, title, status, start_at, end_at, room_id, trainer_id, template_id, max_trainees, notes, digiforma_ref, rooms(name, is_holding, location, status), trainers(id, full_name, color), templates(title, category, duration_hours)'
        )
        .eq('id', id)
        .maybeSingle(),
      supabase.from('rooms').select('id, name, capacity, is_holding, location, status').order('name'),
      supabase.from('trainers').select('*').order('full_name'),
      editable ? allTraineesOf(supabase).then((data) => ({ data })) : Promise.resolve({ data: [] as any[] }),
      supabase.from('session_trainees').select('status, trainees(id, full_name, email, company, first_name, last_name)').eq('session_id', id),
      supabase.from('session_days').select('day, start_time, end_time').eq('session_id', id),
    ]);

  if (!session) notFound();

  // Vitesse : toutes les requêtes indépendantes partent tout de suite, en parallèle,
  // au lieu de s'enchaîner une par une (chacune attendue plus bas, là où elle sert).
  const start = <T,>(q: PromiseLike<T>) => Promise.resolve(q);
  const earlyValidatedIds = ((links as any[]) || [])
    .filter((l) => l.status === 'validee')
    .map((l) => one<any>(l.trainees)?.id as string | undefined)
    .filter(Boolean) as string[];
  const early = {
    settings: start(supabase.from('app_settings').select('*').eq('id', true).maybeSingle()),
    dayTrainers: loadDayTrainers(supabase, [id]),
    reservations: loadReservations(supabase, [id]),
    absences: start(
      supabase
        .from('trainer_absences')
        .select('id, trainer_id, start_date, end_date, kind, note')
        .lte('start_date', session.end_at.slice(0, 10))
        .gte('end_date', session.start_at.slice(0, 10))
    ),
    poec: start(supabase.from('sessions').select('poec_id, poec_programs(id, title, kind)').eq('id', id).maybeSingle()),
    // Lien Digiforma des autres documents (migration 36).
    // Plusieurs liens (migration 55), sinon le lien unique.
    digiforma: start(supabase.from('sessions').select('digiforma_docs_url, digiforma_links').eq('id', id).maybeSingle()),
    // Départs anticipés (migration 56).
    departs: start(supabase.from('early_departures').select(DEPART_SELECT).eq('session_id', id).order('departed_at')),
    digiformaDone: start(supabase.from('session_forms').select('data, completed').eq('session_id', id).eq('kind', 'digiforma').maybeSingle()),
    track: Promise.all([
      start(supabase.from('sessions').select('created_by, manager_id, created_at, authorizations').eq('id', id).maybeSingle()),
      start(
        supabase
          .from('session_trainees')
          .select('trainee_id, added_by, added_at, status_by, status_at, followup_by, followup_count, last_followup_at, last_followup_by, followup_note')
          .eq('session_id', id)
      ),
      start(supabase.from('session_activity').select('id, action, detail, created_at, actor_id').eq('session_id', id).order('created_at', { ascending: false }).limit(150)),
      loadStaff(supabase as any),
    ]),
    billing: Promise.all([
      start(supabase.from('sessions').select('billing_done, billing_done_at, billing_done_by, billing_note').eq('id', id).maybeSingle()),
      start(supabase.from('session_invoices').select(INVOICE_SELECT).eq('session_id', id).order('created_at')),
    ]),
    cursus: start(supabase.from('session_trainees').select('trainee_id, cursus').eq('session_id', id)),
    docs: loadDocs(supabase as any),
    docSigs: loadDocSignatures(supabase as any, 'trainee_id', earlyValidatedIds),
    autor: loadAuthorizations(supabase as any, earlyValidatedIds),
    loans: Promise.all([
      start(
        supabase
          .from('clothing_loans')
          .select(LOAN_SELECT)
          .or(earlyValidatedIds.length ? `session_id.eq.${id},trainee_id.in.(${earlyValidatedIds.join(',')})` : `session_id.eq.${id}`)
      ),
      earlyValidatedIds.length ? start(supabase.from('trainees').select('id, address').in('id', earlyValidatedIds)) : Promise.resolve({ data: [] as any[] }),
    ]),
  };

  // Lectures indépendantes lancées toutes ensemble (au lieu de l'une après l'autre).
  // Avis clients (QR codes et présentation « Votre avis compte ! ») : lus pendant le reste.
  const avisP = loadAvis(supabase).catch(() => null);
  // Catalogue (changement de formation) et lien Digiforma : lus pendant le reste.
  const catalogP = editable
    ? start(supabase.from('templates').select('id, title, category, duration_hours').order('title')).then(({ data }) => withoutSessionOnly(supabase, (data as any[]) || []))
    : Promise.resolve([] as any[]);
  const dfPlacedP = editable
    ? start(supabase.from('digiforma_modules').select('key', { count: 'exact', head: true }).eq('placed_session_id', id)).then((r) => r.count || 0)
    : Promise.resolve(0);
  const formsP = start(supabase.from('session_forms').select('kind, data, completed, completed_at').eq('session_id', id));
  const sessFlagsP = start(supabase.from('sessions').select('*').eq('id', id).maybeSingle());
  const modulesP = Promise.all([
    supabase.from('session_modules').select('id, session_id, position, name, start_day, end_day, duration_hours').eq('session_id', id).order('position'),
    supabase.from('session_trainee_modules').select('trainee_id, module_id').eq('session_id', id),
  ]);
  const sigP = start(supabase.from('attendance_signatures').select('signer, trainee_id, day, half, status').eq('session_id', id));
  const entriesP = start(supabase.from('dossier_entries').select('document_id, data, completed, updated_at').eq('session_id', id));
  // Jours fériés de la période (migration 48) et titres d'habilitation (migration 46).
  const shiftsP = start(supabase.from('session_holiday_shifts').select('holiday, label, status, detail').eq('session_id', id).order('holiday'));
  const titlesP = start(supabase.from('habilitation_titles').select('id, trainee_id, file_name, mime, size, source, created_at').eq('session_id', id).order('created_at'));
  // Supports de cours et documents de la formation (fiche du catalogue).
  const templateIdP: Promise<string | null> = (session as any).template_id
    ? Promise.resolve((session as any).template_id as string)
    : Promise.resolve(supabase.from('templates').select('id').eq('title', session.title).limit(1)).then(({ data }) => (data as any[])?.[0]?.id ?? null);
  const tplP = templateIdP.then((tid) =>
    Promise.all([
      tid ? supabase.from('template_links').select('id, label, url').eq('template_id', tid).order('position') : Promise.resolve({ data: [] as any[] }),
      // Formateurs habilités pour cette formation (seuls proposés).
      tid ? supabase.from('template_trainers').select('trainer_id').eq('template_id', tid) : Promise.resolve({ data: [] as any[] }),
      tid
        ? supabase.from('dossier_documents').select('*').or(`session_id.eq.${id},template_id.eq.${tid}`).order('position')
        : supabase.from('dossier_documents').select('*').eq('session_id', id).order('position'),
      tid ? supabase.from('templates').select('*').eq('id', tid).maybeSingle() : Promise.resolve({ data: null }),
    ])
  );

  const [{ data: modules }, { data: moduleLinks }] = await modulesP;
  // Anciens modules « Jour 1, Jour 2… » d'une journée : renommés par leur date (« Lun. 16/11 »).
  if (editable) {
    for (const m of (modules as any[]) || []) {
      if (/^jour\s*\d+$/i.test(String(m.name).trim()) && String(m.start_day).slice(0, 10) === String(m.end_day).slice(0, 10)) {
        const name = dayModuleName(String(m.start_day));
        const { error: re } = await supabase.from('session_modules').update({ name }).eq('id', m.id);
        if (!re) m.name = name;
      }
    }
  }
  const [{ data: formationLinks }, { data: qualifiedRows }, { data: docRows }, { data: tplOpt }] = await tplP;
  const qualifiedTrainerIds = ((qualifiedRows as any[]) || []).map((r) => r.trainer_id as string);

  const traineeModules: Record<string, string[]> = {};
  for (const l of moduleLinks || []) (traineeModules[l.trainee_id] ||= []).push(l.module_id);

  const enrolled = (links || [])
    .map((l: any) => {
      const t = one(l.trainees);
      return t ? { ...t, status: l.status as 'validee' | 'en_attente' } : null;
    })
    .filter(Boolean) as any[];

  // Dossier de formation : émargement + documents (vide si la migration 16 n'est pas faite).
  const [{ data: sigRows, error: dossierError }, { data: entryRows }] = await Promise.all([sigP, entriesP]);
  // Toutes les fiches de la session en une lecture (tour de table, appréciation, réussite, habilitation, grilles, certificats).
  const [{ data: formRows, error: formsError }, { data: sessRow }] = await Promise.all([formsP, sessFlagsP]);
  const formOf = (kind: string) => ((formRows as any[]) || []).find((f) => f.kind === kind) || null;
  // Tour de table intégré (migration 17) : activé par défaut, désactivable par formation.
  const formRow = formOf('tour_de_table');
  const formError = formsError;
  // Fiches d'appréciation individuelle (migration 21) : réglage de la session, sinon de la formation.
  const faiRow = formOf('appreciation');
  const faiError = formsError;
  const sessFlag = sessRow && 'fiche_appreciation' in (sessRow as any) ? { fiche_appreciation: (sessRow as any).fiche_appreciation } : null;
  const flagError = sessRow && !('fiche_appreciation' in (sessRow as any)) ? { message: 'migration 21' } : null;
  // Certificats de réalisation (migration 72) : nature de l'action choisie par le formateur.
  const certRow = (tplOpt as any)?.certificat_realisation ? formOf('certificat') : null;
  // Attestations de réussite (migration 39) : modèles choisis sur la formation.
  const arModels = reussiteModels((tplOpt as any)?.attestation_reussite);
  const arRow = arModels.length ? formOf('reussite') : null;
  // Certificats d'habilitation (migration 51) : symboles de la formation (réglage, sinon intitulé).
  const habOnSession = (tplOpt as any) ? habEnabled((tplOpt as any).habilitation_symbols, (tplOpt as any).title || session.title) : false;
  const habSymbols = habOnSession ? habSuggested((tplOpt as any).habilitation_symbols, (tplOpt as any).title || session.title) : [];
  const habRow = habOnSession ? formOf('habilitation') : null;
  // Grilles d'évaluation pratique (IRVE : migration 63, Maintenance IRVE : 64) :
  // réglage de la session, sinon de la formation, sinon d'après l'intitulé.
  const gridTitle = (tplOpt as any)?.title || session.title;
  const evalGridEntries = GRIDS.map((def) => {
    const col = def.kind === 'maint_grille' ? 'grille_maintenance' : 'grille_irve';
    // Migration absente : pas de grille.
    if (!sessRow || !(col in (sessRow as any))) return null;
    const tplFlag: boolean | null = typeof (tplOpt as any)?.[col] === 'boolean' ? (tplOpt as any)[col] : null;
    const sessFlag2: boolean | null = (sessRow as any)?.[col] ?? null;
    return [def.kind, {
      sessionFlag: sessFlag2,
      templateFlag: tplFlag,
      on: gridRequired(def, sessFlag2, tplFlag, gridTitle),
      data: formsError ? null : ((formOf(def.kind) as any)?.data as any) || null,
    }] as const;
  });
  // Grille affichée dans le dossier seulement si sa case est cochée.
  const evalGrids = Object.fromEntries(evalGridEntries.filter((x): x is NonNullable<typeof x> => x !== null && x[1].on));
  const [{ data: shiftRows }, { data: titleRows, error: titleError }] = await Promise.all([shiftsP, titlesP]);
  const holidayShifts = ((shiftRows as any[]) || []).filter((h) => isClosedHoliday(String(h.holiday).slice(0, 10)));
  const tourDeTable =
    formError || (tplOpt as any)?.tour_de_table === false
      ? null
      : {
          data: ((formRow as any)?.data as any) || null,
          completed: Boolean((formRow as any)?.completed),
          completedAt: (formRow as any)?.completed_at ? new Date((formRow as any).completed_at).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }) : null,
        };
  // Mentions légales des documents (migration 18) ; ignorées si absentes.
  const { data: settings } = await early.settings;
  const legal = {
    siret: ((settings as any)?.siret as string) || null,
    nda: ((settings as any)?.nda as string) || null,
    city: ((settings as any)?.signature_city as string) || 'Cuincy',
  };
  const slots = sessionSlots(session.start_at, session.end_at, (dayRows as any) || []);
  const validatedTrainees = enrolled
    .filter((t: any) => t.status === 'validee')
    .map((t: any) => ({
      id: t.id as string,
      name: t.last_name ? `${String(t.last_name).toUpperCase()} ${t.first_name || ''}`.trim() : (t.full_name as string),
      company: (t.company as string | null) ?? null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const expected: Record<string, string[]> = {};
  if ((modules || []).length) {
    for (const s of slots) expected[slotKey(s)] = expectedOn(s.day, validatedTrainees.map((t) => t.id), (modules as any) || [], traineeModules);
  }
  // Remplaçants jour par jour (migration 19) et congés des formateurs sur la période.
  const dayTrainerMap = await early.dayTrainers;
  const reservations = (await early.reservations)[id] || [];
  const dayTrainers = dayTrainerMap[id] || {};
  const { data: periodAbsences } = await early.absences;
  const trainerName = (tid: string | null) => (tid ? (((trainers as any[]) || []).find((t) => t.id === tid)?.full_name as string | undefined) : undefined);
  // Documents (attestations, grilles, fiches) : seul le formateur principal y figure, jamais un remplaçant
  // ni un certificateur externe venu un jour. Les remplaçants restent affichés sur la fiche.
  const replacementNames = [...new Set(Object.values(dayTrainers).map((d) => (d.trainer_id ? trainerName(d.trainer_id) : d.external_name ? `${d.external_name} (certificateur externe)` : null)).filter(Boolean) as string[])];
  let { data: dfRow, error: dfError } = await early.digiforma;
  if (dfError) ({ data: dfRow, error: dfError } = await supabase.from('sessions').select('digiforma_docs_url').eq('id', id).maybeSingle());
  const { data: dfDoneRow } = await early.digiformaDone;
  const isOwn =
    Boolean(profile?.trainer_id) &&
    (profile?.trainer_id === (session as any).trainer_id || Object.values(dayTrainers).some((d) => d.trainer_id === profile?.trainer_id));
  // Template docs first (dans l'ordre du catalogue), puis ceux propres à la session.
  const documents = [...((docRows as any[]) || [])].sort((a, b) => Number(!!a.session_id) - Number(!!b.session_id) || a.position - b.position);

  const room = one((session as any).rooms) as { name: string; is_holding: boolean | null; location: string | null; status?: string | null } | null;
  const trainer = one((session as any).trainers) as { id: string; full_name: string; color: string | null } | null;
  const template = one((session as any).templates) as { title: string; category: string | null; duration_hours: number } | null;
  const hours = sessionHours(session.start_at, session.end_at, (dayRows as any) || []);
  // Une série d'attestations par modèle (P1, P2, P3… toujours séparées) : le
  // module de la session du même nom donne les dates, la durée et les stagiaires.
  const allDays = dayHours(session.start_at, session.end_at, (dayRows as any) || []);
  // Certificats de réalisation : action suivie, durée et dates propres à chaque stagiaire
  // quand il ne suit qu'une partie des modules (modules cochés sur Digiforma / sur la fiche).
  const certPerTrainee: Record<string, { action: string; hours: number; days: number; startDate: string; endDate: string }> = {};
  {
    const mods = ((modules as any[]) || []) as { id: string; name: string; start_day: string; end_day: string; duration_hours: number | null }[];
    for (const t of validatedTrainees) {
      const ids = traineeModules[t.id];
      if (!ids?.length || !mods.length) continue;
      const mine = mods.filter((m) => ids.includes(m.id)).sort((a, b) => String(a.start_day).localeCompare(String(b.start_day)));
      if (!mine.length || mine.length === mods.length) continue;
      const days = allDays.filter((d) => mine.some((m) => d.day >= String(m.start_day).slice(0, 10) && d.day <= String(m.end_day).slice(0, 10)));
      // Module découpé par l'émargement (« INITIAL · Lun. 16/11 → … ») : son nom d'origine.
      const names = [...new Set(mine.map((m) => String(m.name).split(' · ')[0].trim()))];
      const fromModules = mine.reduce((n, m) => n + (Number(m.duration_hours) || 0), 0);
      certPerTrainee[t.id] = {
        action: names.join(' + '),
        hours: fromModules || Math.round((days.reduce((n, d) => n + d.minutes, 0) / 60) * 100) / 100,
        days: countDays(days.map((d) => d.minutes)),
        startDate: String(mine[0].start_day).slice(0, 10),
        endDate: mine.map((m) => String(m.end_day).slice(0, 10)).sort().reverse()[0],
      };
    }
  }
  const durationText = (h: number, d: number) => `${formatHours(h)} (${String(d).replace('.', ',')} jour${d > 1 ? 's' : ''})`;
  const arSeries = arModels.map((model) => {
    const mods = reussiteModules(model, ((modules as any[]) || []) as { id: string; name: string; start_day: string; end_day: string; duration_hours: number | null }[]);
    const mod = mods[0];
    if (mod) {
      const modIds = new Set(mods.map((m) => m.id));
      const days = allDays.filter((d) => d.day >= mod.start_day && d.day <= mod.end_day);
      const h = mod.duration_hours != null ? Number(mod.duration_hours) : Math.round(days.reduce((n, d) => n + d.minutes, 0) / 6) / 10;
      return {
        model,
        startDate: mod.start_day,
        endDate: mod.end_day,
        duration: durationText(h, countDays(days.map((d) => d.minutes))),
        // Stagiaires de l'un des modules qui comprennent ce modèle (ex. « P1 P2 » et « P1 P2 P3 » pour P1).
        trainees: validatedTrainees.filter((t) => !traineeModules[t.id]?.length || traineeModules[t.id].some((m) => modIds.has(m))),
      };
    }
    return {
      model,
      startDate: session.start_at.slice(0, 10),
      endDate: session.end_at.slice(0, 10),
      // Seul modèle : la session entière ; sinon la durée habituelle du modèle.
      duration: arModels.length === 1 ? durationText(hours, countDays(allDays.map((d) => d.minutes))) : durationText(model.hours, model.days),
      trainees: validatedTrainees,
    };
  });
  // Parcours POEC (migration 23) : erreur ignorée si la migration manque.
  const poecRes: any = await early.poec;
  // Sans la migration 43 (type de parcours) : titre seul.
  const poecRow = poecRes.error ? (await supabase.from('sessions').select('poec_id, poec_programs(id, title)').eq('id', id).maybeSingle()).data : poecRes.data;
  const poec = one((poecRow as any)?.poec_programs) as { id: string; title: string; kind?: string | null } | null;
  // Parcours facturé à la fin (une facture par apprenant, migration 84) : pas de facturation de la session.
  // Stagiaires greffés (hors groupe) : la session reste à facturer, pour eux seulement.
  const billingSplit = poec ? await (async () => {
    const { deferredSessions, graftedSessions } = await import('@/lib/program-billing');
    const row = [{ id, poec_id: poec.id }];
    const [d, g] = await Promise.all([deferredSessions(supabase as any, row), graftedSessions(supabase as any, row)]);
    return { deferred: d.get(id) || null, grafted: g.get(id) || null };
  })() : { deferred: null, grafted: null };
  const endBilled = billingSplit.deferred;
  void endBilledPrograms;
  // Liens Digiforma : stagiaires concernés (groupe du parcours) et sessions qui partagent le même lien.
  const dfLinks = dfError ? [] : readDfLinks(dfRow as any);
  let dfGroup: string[] | null = null;
  if ((poecRow as any)?.poec_id) {
    const { data: members } = await supabase.from('poec_trainees').select('trainee_id').eq('program_id', (poecRow as any).poec_id);
    dfGroup = ((members as any[]) || []).map((m) => m.trainee_id as string);
  }
  const dfShared: Record<string, { id: string; title: string; trainer: string | null }[]> = {};
  if (dfLinks.length) {
    const day = 86400000;
    const { data: near } = await supabase
      .from('sessions')
      .select('id, title, digiforma_docs_url, digiforma_links, trainers(full_name)')
      .neq('id', id)
      .not('digiforma_docs_url', 'is', null)
      .gte('end_at', new Date(new Date(session.start_at).getTime() - 60 * day).toISOString())
      .lte('start_at', new Date(new Date(session.end_at).getTime() + 60 * day).toISOString());
    for (const o of (near as any[]) || []) {
      const theirs = readDfLinks(o);
      for (const l of dfLinks) {
        if (theirs.some((t) => sameDfUrl(t.url, l.url))) (dfShared[l.id] ||= []).push({ id: o.id, title: o.title, trainer: one(o.trainers)?.full_name || null });
      }
    }
  }
  // Ce qui reste à faire sur Digiforma (migration 81), relu par la synchronisation.
  const { data: progRow } = dfLinks.length ? await supabase.from('digiforma_progress').select('data').eq('session_id', id).maybeSingle() : { data: null };
  const digiformaDocs = dfError
    ? null
    : {
        progress: ((progRow as any)?.data as any) || null,
        live: new Date(session.start_at) <= new Date() && Date.now() - new Date(session.end_at).getTime() < 14 * 86400000,
        links: dfLinks,
        none: isDfNone(dfRow as any),
        done: dfDoneMap(dfLinks, dfDoneRow as any),
        trainees: validatedTrainees.map((t) => ({ id: t.id, name: t.name })),
        group: dfGroup,
        shared: dfShared,
      };
  // Parcours personnalisé : titre d'habilitation jamais demandé (le réglage du catalogue ne change pas).
  const customProgram = poec?.kind === 'personnalise';

  // Organisation interne (migration 24) : créée par, gestionnaire, suivi des inscriptions, historique.
  const [{ data: trackRow, error: trackError }, { data: trackLinks }, { data: activity }, staff] = await early.track;
  // Facturation (migration 30) : ignorée si la migration manque.
  const [{ data: billRow, error: billError }, { data: invoiceRows }] = await early.billing;
  const billing = billError
    ? null
    : {
        done: Boolean((billRow as any)?.billing_done),
        doneAt: (billRow as any)?.billing_done_at ?? null,
        doneBy: (billRow as any)?.billing_done_by ?? null,
        note: (billRow as any)?.billing_note ?? null,
      };
  // Initial / recyclage (migration 29) : ignoré si la migration manque.
  const { data: cursusRows, error: cursusError } = await early.cursus;
  // Boutons Initial / Recyclage : seulement si la formation est « disponible en recyclage » (migration 33).
  const recyclageOn = Boolean((tplOpt as any)?.recyclage_available);
  const cursusMap: Record<string, 'initial' | 'recyclage' | null> = cursusError
    ? {}
    : Object.fromEntries(((cursusRows as any[]) || []).map((r) => [r.trainee_id, r.cursus ?? null]));
  const cursus = cursusError || !recyclageOn ? null : cursusMap;
  const tracking: Record<string, TraineeTracking> | null = trackError
    ? null
    : Object.fromEntries(
        ((trackLinks as any[]) || []).map((r) => [
          r.trainee_id,
          {
            addedBy: r.added_by, addedAt: r.added_at, statusBy: r.status_by, statusAt: r.status_at, followupBy: r.followup_by,
            followupCount: r.followup_count || 0, lastFollowupAt: r.last_followup_at, lastFollowupBy: r.last_followup_by, followupNote: r.followup_note,
          },
        ])
      );
  // Autorisations (droit à l'image, livrets, vêtements TST) des stagiaires validés.
  // Documents à signer gérés par l'administrateur (migration 28).
  const allDocs = await early.docs;
  const trainingDocs = customDocsOf(allDocs, 'stagiaire');
  const autorKinds = trackError
    ? []
    : sessionKinds((trackRow as any)?.authorizations ?? null, (tplOpt as any)?.authorizations ?? null).filter((k) => builtinActive(allDocs, k));
  const validatedIds = enrolled.filter((t: any) => t.status === 'validee').map((t: any) => t.id as string);
  const docSigs = trainingDocs.length ? await early.docSigs : [];
  const autorRows = trackError ? [] : await early.autor;
  // Prêts de vêtements TST (migration 27) : ceux de la session + ceux pas rendus d'avant.
  const [{ data: loanRows, error: loanError }, { data: addrRows }] = await early.loans;
  const allLoans = ((loanRows as ClothingLoan[]) || []);
  const sessionLoans = allLoans.filter((l) => l.session_id === id);
  const otherOpenLoans = allLoans.filter((l) => l.session_id !== id && ['prete', 'incomplet'].includes(loanStatus(l)));
  const addressOf = (tid: string) => ((addrRows as any[]) || []).find((r) => r.id === tid)?.address || null;

  // Départs anticipés (migration 56) : possibles selon la formation (jamais pour l'IRVE).
  const { data: departRows, error: departError } = await early.departs;
  const departures = ((departRows as EarlyDeparture[]) || []);
  const departOn = departureAllowed((tplOpt as any)?.early_departure, (tplOpt as any)?.title || session.title);

  // Session commencée / terminée : liste des stagiaires figée, fiche réorganisée.
  const started = sessionStarted(session.start_at);
  const ended = session.end_at.slice(0, 16) <= parisNowKey();
  const sessionDays = weekdaysBetween(session.start_at, session.end_at);
  const todayIndex = sessionDays.indexOf(parisNowKey().slice(0, 10));

  // Papiers stagiaires (droit à l'image, livrets, vêtements, départs anticipés) : sous la facturation.
  const papersPanel = (
    <>
          <PapersCarousel
            slides={[
              ...(!trackError
                ? [{
                    key: 'autorisations',
                    label: 'Autorisations',
                    node: (
                      <SessionAutorisations
                        sessionId={session.id}
                        title={session.title}
                        kinds={autorKinds}
                        overridden={(trackRow as any)?.authorizations != null}
                        canManage={editable}
                        canCollect={canEditStartTimes(profile?.role) || isOwn}
                        rows={validatedTrainees.map((t) => ({
                          id: t.id,
                          name: t.name,
                          auths: autorRows.filter((a) => a.trainee_id === t.id),
                          docSigs: docSigs.filter((x) => x.trainee_id === t.id),
                        }))}
                        customDocs={trainingDocs}
                        cachet={editable ? ((settings as any)?.cachet_image as string) || null : null}
                      />
                    ),
                  }]
                : []),
              ...(!loanError && builtinActive(allDocs, 'vetements') && (canEditStartTimes(profile?.role) || isOwn)
                ? [{
                    key: 'vetements',
                    label: 'Vêtements prêtés',
                    badge: sessionLoans.length ? String(sessionLoans.length) : null,
                    node: (
                      <SessionLoans
                        sessionId={session.id}
                        trainees={validatedTrainees.map((t) => ({ id: t.id, name: t.name, address: addressOf(t.id) }))}
                        loans={sessionLoans}
                        otherOpen={otherOpenLoans}
                        canManage={editable}
                        cachet={editable ? ((settings as any)?.cachet_image as string) || null : null}
                      />
                    ),
                  }]
                : []),
              ...(!departError && (departOn || departures.length)
                ? [{
                    key: 'departs',
                    label: 'Départs anticipés',
                    badge: departures.length ? String(departures.length) : null,
                    node: (
                      <SessionDeparts
                        sessionId={session.id}
                        title={(tplOpt as any)?.title || session.title}
                        departures={departures}
                        trainees={validatedTrainees}
                        canCollect={departOn && (canEditStartTimes(profile?.role) || isOwn)}
                        canManage={editable}
                        doc={
                          editable
                            ? {
                                formationTitle: (tplOpt as any)?.title || session.title,
                                sessionTitle: session.title,
                                startDate: session.start_at.slice(0, 10),
                                endDate: session.end_at.slice(0, 10),
                                lieu: room?.is_holding ? null : (room as any)?.status === 'exterieur' ? buildingAddress(room as any) : streetAddress(room),
                                director: directorLine(((settings as any)?.director_name as string) || 'Madame Aurélie Lancelle'),
                                city: legal.city,
                                siret: legal.siret,
                                nda: legal.nda,
                                cachet: ((settings as any)?.cachet_image as string) || null,
                              }
                            : null
                        }
                      />
                    ),
                  }]
                : []),
            ]}
          />
    </>
  );

  // Blocs de travail (dossier) : juste après les stagiaires.
  // Attestation de formation AIPR (migration 82) : formation AIPR d'après son intitulé.
  const tplTitle = (Array.isArray((session as any).templates) ? (session as any).templates[0] : (session as any).templates)?.title || null;
  let aiprInfo: AiprInfo | null = null;
  if (isAipr(session.title, tplTitle) && !dossierError) {
    const { data: lastRows } = await supabase.from('session_forms').select('data, updated_at').eq('kind', 'aipr').neq('session_id', session.id).order('updated_at', { ascending: false }).limit(1);
    aiprInfo = {
      data: (formOf('aipr')?.data as AiprData) || null,
      lastIdentifiant: ((lastRows as any[]) || [])[0]?.data?.identifiant || null,
      trainees: validatedTrainees,
      title: session.title,
      startDate: session.start_at.slice(0, 10),
      endDate: session.end_at.slice(0, 10),
      hours,
      days: countDays(dayHours(session.start_at, session.end_at, (dayRows as any) || []).map((d) => d.minutes)),
      place: room?.is_holding ? null : trainingPlace(room),
      representant: REUSSITE_SIGNATAIRE,
      agrement: ((settings as any)?.agrement as string) || null,
      cachet: editable ? ((settings as any)?.cachet_image as string) || null : null,
      legal,
    };
  }
  const workPanels = (
      <>

          {dossierError ? (
            editable && (
              <div role="status" className="alert alert-warning">
                Dossier de formation dématérialisé : exécute la migration 16 (supabase/migration_phase16.sql) dans Supabase pour l’activer.
              </div>
            )
          ) : (
            <DossierPanel
              sessionId={session.id}
              title={session.title}
              period={
                session.start_at.slice(0, 10) === session.end_at.slice(0, 10)
                  ? `Le ${session.start_at.slice(0, 10).split('-').reverse().join('/')}`
                  : `Du ${session.start_at.slice(0, 10).split('-').reverse().join('/')} au ${session.end_at.slice(0, 10).split('-').reverse().join('/')}`
              }
              room={room?.is_holding ? null : room?.name || null}
              trainerName={trainer?.full_name || null}
              slots={slots}
              trainees={validatedTrainees.map((t) => ({ ...t, cursus: recyclageOn ? cursusMap[t.id] ?? null : null }))}
              expected={expected}
              signatures={(sigRows as any) || []}
              documents={documents}
              entries={(entryRows as any) || []}
              canFill={canEditStartTimes(profile?.role) || isOwn}
              canManage={editable}
              tourDeTable={tourDeTable}
              titleFiles={titleError ? null : ((titleRows as any) || [])}
              evalGrids={
                Object.keys(evalGrids).length
                  ? {
                      grids: evalGrids,
                      dates:
                        session.start_at.slice(0, 10) === session.end_at.slice(0, 10)
                          ? `Le ${session.start_at.slice(0, 10).split('-').reverse().join('/')}`
                          : `Du ${session.start_at.slice(0, 10).split('-').reverse().join('/')} au ${session.end_at.slice(0, 10).split('-').reverse().join('/')}`,
                      trainer: (trainer?.full_name || '') || '',
                    }
                  : null
              }
              habilitation={
                habOnSession
                  ? {
                      session: {
                        title: (tplOpt as any)?.title || session.title,
                        symbols: habSymbols,
                        startDate: session.start_at.slice(0, 10),
                        endDate: session.end_at.slice(0, 10),
                        hours,
                        days: countDays(dayHours(session.start_at, session.end_at, (dayRows as any) || []).map((d) => d.minutes)),
                        lieu: room?.is_holding
                          ? null
                          : (room as any)?.status === 'exterieur'
                            ? buildingAddress(room as any)
                            : streetAddress(room)
                              ? `Centre CF RESEAUX - ${streetAddress(room)!.replace(',', '')}`
                              : null,
                        // Objectifs du certificat (migration 52), sinon ceux de fin de formation.
                        objectifs: (tplOpt as any)?.objectifs_habilitation || (tplOpt as any)?.objectifs || null,
                        director: directorLine(((settings as any)?.director_name as string) || 'Madame Aurélie Lancelle'),
                        city: legal.city,
                        siret: legal.siret,
                        nda: legal.nda,
                        cachet: ((settings as any)?.cachet_image as string) || null,
                        certNames: Object.fromEntries(
                          enrolled.map((t: any) => [t.id, t.last_name ? `${t.first_name || ''} ${String(t.last_name).toUpperCase()}`.trim() : t.full_name])
                        ),
                      },
                      data: ((habRow as any)?.data as any) || null,
                    }
                  : null
              }
              titleRequired={Boolean((tplOpt as any)?.titre_habilitation) && !customProgram}
              me={profile ? { id: profile.id, name: profile.full_name } : null}
              digiforma={digiformaDocs}
              reussite={
                arSeries.length
                  ? {
                      session: {
                        series: arSeries,
                        lieu: room?.is_holding
                          ? null
                          : (room as any)?.status === 'exterieur'
                            ? buildingAddress(room as any)
                            : streetAddress(room)
                              ? `Centre CF RÉSEAUX - ${streetAddress(room)}`
                              : null,
                        trainerName: (trainer?.full_name || '') || null,
                      },
                      data: ((arRow as any)?.data as any) || null,
                    }
                  : null
              }
              appreciation={
                faiError || flagError
                  ? null
                  : {
                      required: appreciationRequired((sessFlag as any)?.fiche_appreciation ?? null, (tplOpt as any)?.fiche_appreciation),
                      sessionFlag: (sessFlag as any)?.fiche_appreciation ?? null,
                      templateFlag: Boolean((tplOpt as any)?.fiche_appreciation),
                      data: ((faiRow as any)?.data as any) || null,
                      codification: codificationOf((tplOpt as any)?.codification, (tplOpt as any)?.title || session.title),
                      startDate: session.start_at.slice(0, 10),
                      endDate: session.end_at.slice(0, 10),
                      lieu: room?.is_holding ? null : buildingAddress(room),
                      trainerNames: (trainer?.full_name || '') || null,
                      // Attestation / appréciation des compétences : bureau et administrateur uniquement.
                      finFormation: editable
                        ? {
                            actionTitle: session.title,
                            formationTitle: (tplOpt as any)?.title || session.title,
                            objectifs: (tplOpt as any)?.objectifs ?? null,
                            competences: (tplOpt as any)?.competences ?? null,
                            objectifsRecyclage: (tplOpt as any)?.objectifs_recyclage ?? null,
                            competencesRecyclage: (tplOpt as any)?.competences_recyclage ?? null,
                            // Jours précis : un jour de moins de 5 h compte pour une demi-journée.
                            days: countDays(dayHours(session.start_at, session.end_at, (dayRows as any) || []).map((d) => d.minutes)),
                            hours,
                            hoursRecyclage: (tplOpt as any)?.duration_hours_recyclage ?? null,
                            address: room?.is_holding ? null : streetAddress(room),
                            signataire: ((settings as any)?.signataire as string) || 'GRÉBERT MATTHIEU',
                            agrement: ((settings as any)?.agrement as string) || 'CTST-2026-27/1/P',
                            cachet: ((settings as any)?.cachet_image as string) || null,
                            // Périmètre d'habilitation (migration 71) : 3e page de l'appréciation des compétences.
                            perimetre: perimetreOf((tplOpt as any)?.perimetre_habilitation),
                          }
                        : null,
                    }
              }
              aipr={aiprInfo}
              avis={await avisP}
              certificats={
                // Certificats de réalisation (migration 72) : rempli par le formateur, téléchargé par le bureau.
                (tplOpt as any)?.certificat_realisation
                  ? {
                      data: ((certRow as any)?.data as any) || null,
                      canDownload: editable,
                      actionTitle: session.title,
                      startDate: session.start_at.slice(0, 10),
                      endDate: session.end_at.slice(0, 10),
                      days: countDays(dayHours(session.start_at, session.end_at, (dayRows as any) || []).map((d) => d.minutes)),
                      hours,
                      hoursRecyclage: (tplOpt as any)?.duration_hours_recyclage ?? null,
                      perTrainee: certPerTrainee,
                      representant: REUSSITE_SIGNATAIRE,
                      agrement: ((settings as any)?.agrement as string) || 'CTST-2026-27/1/P',
                      cachet: ((settings as any)?.cachet_image as string) || null,
                    }
                  : null
              }
              dayTrainerNames={Object.fromEntries(Object.entries(dayTrainers).map(([d, x]) => [d, trainerName(x.trainer_id) || x.external_name || '']))}
              place={room?.is_holding ? null : trainingPlace(room)}
              legal={legal}
              billingDone={billing ? billing.done : null}
            />
          )}
      </>
    );

  return (
    <main>
      <section className="content">
        <header>
          <div>
            <BackLink fallback="/" />
            <p className="eyebrow">Fiche session</p>
            <h1 style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {session.title}
              <SessionStatus status={session.status} startAt={session.start_at} endAt={session.end_at} nowKey={parisNowKey()} />
            </h1>
            <p style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span>
                {room?.is_holding
                  ? 'Salle à affecter'
                  : (room as any)?.status === 'exterieur'
                    ? `Formation extérieure (INTRA) · ${room?.name}${room?.location ? ` · ${room.location}` : ''}`
                    : room?.name || 'Salle non définie'}
              </span>·
              <span>{formatSessionPeriod(session.start_at, session.end_at)}</span>·
              <span>{formatHours(hours)}</span>
              {trainer && (
                <>
                  ·
                  <Link href={`/formateurs/${trainer.id}`} className="trainer-tag" style={{ textDecoration: 'none' }}>
                    <span className="swatch" style={{ background: trainer.color || DEFAULT_TRAINER_COLOR }} aria-hidden />
                    {trainer.full_name}
                  </Link>
                </>
              )}
              {replacementNames.length > 0 && (
                <span className="sc-replaced" title="Remplaçant(s) certains jours">
                  Remplacé certains jours par {replacementNames.join(', ')}
                </span>
              )}
            </p>
          </div>
          <div className="header-actions">
            {editable && (
              <JumpButton target="infos" className="btn primary">
                <Pencil size={15} aria-hidden /> Modifier la session
              </JumpButton>
            )}
            {editable && !started && (
              <JumpButton target="stagiaires">
                <UserPlus size={15} aria-hidden /> Ajouter des stagiaires
              </JumpButton>
            )}
          </div>
        </header>

        {/* Session terminée : écran de clôture pour l'équipe (dossier, prêts, facturation). */}
        {ended && editable && (
          <Suspense fallback={null}>
            <ClosurePanel sessionId={session.id} open={sp.cloture === '1'} canBill={Boolean((profile as any)?.can_invoice) || profile?.role === 'admin'} />
          </Suspense>
        )}

        {started && !(ended && editable) && (
          <div role="status" className={`session-live ${ended ? 'ended' : 'live'}`}>
            <strong>{ended ? 'Session terminée' : todayIndex >= 0 ? `Session en cours · jour ${todayIndex + 1} sur ${sessionDays.length}` : 'Session en cours'}</strong>
            <span>
              {ended
                ? 'Liste des stagiaires figée. Reste à boucler le dossier : documents, attestations, facturation.'
                : 'Liste des stagiaires figée. Ci-dessous : stagiaires, autorisations (QR code), vêtements et dossier de formation.'}
            </span>
          </div>
        )}

        {tracking && (
          <SessionTrackingBar
            sessionId={session.id}
            createdBy={(trackRow as any)?.created_by ?? null}
            createdAt={(trackRow as any)?.created_by ? (trackRow as any)?.created_at : null}
            managerId={(trackRow as any)?.manager_id ?? null}
            staff={staff}
            canManage={editable}
            isAdmin={profile?.role === 'admin'}
          />
        )}

        {poec && (
          <div role="status" className="alert alert-success poec-banner">
            Formation du parcours {customProgram ? '' : 'POEC '}<strong>{poec.title}</strong> : le groupe est inscrit automatiquement.{' '}
            {canManage(profile?.role) && <Link href={`/poec/${poec.id}`}>Ouvrir le parcours</Link>}
          </div>
        )}

        {holidayShifts.map((h: any) => (
          <div key={h.holiday} role="status" className={`alert ${h.status === 'conflit' ? 'alert-error' : 'alert-warning'} holiday-banner`}>
            <CalendarOff size={16} aria-hidden style={{ flex: 'none', marginTop: 2 }} />
            <span>
              {h.status === 'conflit' ? (
                <>
                  <strong>Jour férié le {String(h.holiday).slice(0, 10).split('-').reverse().join('/')} ({h.label})</strong> : pas de formation ce jour-là, mais le décalage automatique est impossible ({h.detail || 'conflit de planning'}). Replanifie la session.
                </>
              ) : h.status === 'decale' ? (
                <>
                  <strong>Jour férié le {String(h.holiday).slice(0, 10).split('-').reverse().join('/')} ({h.label})</strong> : pas de formation ce jour-là, la session a été décalée automatiquement d’un jour ouvré.
                  {' '}Si la direction le passe en « travaillé » dans CF Congés, le décalage sera annulé.
                </>
              ) : (
                <>
                  <strong>Jour férié le {String(h.holiday).slice(0, 10).split('-').reverse().join('/')} ({h.label})</strong> : pas de formation ce jour-là (déjà pris en compte dans les dates).
                </>
              )}
            </span>
          </div>
        ))}

        {room?.is_holding && (
          <div role="status" className="alert alert-warning">
            Session importée de Digiforma : choisis une vraie salle ci-dessous puis enregistre.
          </div>
        )}

        <SessionDetailView
          qualifiedTrainerIds={qualifiedTrainerIds}
          dayTrainerIds={Object.fromEntries(Object.entries(dayTrainers).filter(([, x]) => x.trainer_id).map(([d, x]) => [d, x.trainer_id as string]))}
          dayExternal={Object.fromEntries(Object.entries(dayTrainers).filter(([, x]) => !x.trainer_id).map(([d, x]) => [d, x.external_name || 'Certificateur externe']))}
          focusDay={focusDay}
          reservations={reservations}
          isNew={isNew && editable}
          formationLinks={(formationLinks as any) || []}
          isAdmin={editable}
          canEditSession={editable}
          canEditStartTimes={canEditStartTimes(profile?.role)}
          modules={(modules as any) || []}
          traineeModules={traineeModules}
          isOwnTrainer={isOwn}
          digiformaEnabled={Boolean(process.env.DIGIFORMA_API_TOKEN)}
          session={session as any}
          template={template}
          personalised={Boolean((tplOpt as any)?.session_only)}
          catalog={await catalogP}
          rooms={[...((rooms as any[]) || [])].sort(compareRooms)}
          trainers={(trainers as any) || []}
          enrolled={enrolled}
          allTrainees={allTrainees || []}
          dayOverrides={(dayRows as any) || []}
          tracking={tracking}
          staff={staff}
          cursus={cursus}
          started={started}
          sessionEnded={ended}
          isAdminUser={profile?.role === 'admin'}
          sameDayEdit={profile?.role === 'bureau' && started && firstDayOpen(session.start_at)}
          digiformaLinked={
            Boolean((session as any).digiforma_ref) ||
            Boolean(await dfPlacedP)
          }
          workPanels={workPanels}
          intraCompany={room?.status === 'exterieur' ? room.name : null}
        />

        {billing && (editable || profile?.can_invoice) && endBilled && (
          <section className="panel" id="facturation">
            <h2>Facturation</h2>
            <p className="alert alert-success" style={{ margin: 0 }}>
              Facturée avec le parcours <Link href={`/poec/${endBilled.id}`}>{endBilled.title}</Link> : <strong>une facture par apprenant à la fin du parcours</strong> ({endBilled.end_date.split('-').reverse().join('/')}). Rien à facturer pour cette session.{' '}
              {profile?.can_invoice && <Link href="/facturation?vue=parcours">Voir la facturation du parcours</Link>}
            </p>
          </section>
        )}
        {billing && (editable || profile?.can_invoice) && !endBilled && billingSplit.grafted && (
          <p role="note" className="alert alert-warning billing-graft-note">
            Parcours <Link href={`/poec/${billingSplit.grafted.program.id}`}>{billingSplit.grafted.program.title}</Link> facturé à la fin (une facture par apprenant du groupe) : sur cette session, facture <strong>seulement</strong>{' '}
            {billingSplit.grafted.names.length > 1 ? 'les stagiaires greffés' : 'le stagiaire greffé'} : <strong>{billingSplit.grafted.names.join(', ')}</strong>.
          </p>
        )}
        {billing && (editable || profile?.can_invoice) && !endBilled && (
          <SessionBilling
            sessionId={session.id}
            state={billing}
            invoices={(invoiceRows as Invoice[]) || []}
            companies={[...new Set(validatedTrainees.map((t) => t.company).filter(Boolean) as string[])].sort((a, b) => a.localeCompare(b, 'fr'))}
            canBill={Boolean(profile?.can_invoice)}
            doneByName={billing.doneBy ? staff.find((p) => p.id === billing.doneBy)?.full_name || null : null}
          />
        )}

        {papersPanel}

        {editable && <SessionHistory items={(activity as any) || []} staff={staff} sessionId={session.id} isAdmin={profile?.role === 'admin'} />}
      </section>
    </main>
  );
}

/** « Madame Aurélie Lancelle » → « LANCELLE Aurélie » (formule du certificat). */
function directorLine(name: string): string {
  const words = name.replace(/^(madame|monsieur|mme|mlle|m\.)\s+/i, '').trim().split(/\s+/);
  if (words.length < 2) return name;
  return `${words[words.length - 1].toUpperCase()} ${words.slice(0, -1).join(' ')}`;
}
