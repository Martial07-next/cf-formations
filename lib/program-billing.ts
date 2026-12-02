import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Facturation en fin de parcours (migration 84) : une facture par apprenant,
 * quand le parcours est terminé. GEIQ par défaut ; réglable sur chaque parcours.
 * Les sessions de ces parcours ne sont pas « à facturer » une par une.
 */

export type BillingMode = 'session' | 'fin_apprenant';

/** Mode effectif : celui choisi, sinon GEIQ → fin de parcours. */
export function billingModeOf(p: { title?: string | null; billing_mode?: string | null }): BillingMode {
  if (p.billing_mode === 'session' || p.billing_mode === 'fin_apprenant') return p.billing_mode;
  return /\bgeiq\b/i.test(p.title || '') ? 'fin_apprenant' : 'session';
}

export type EndProgram = { id: string; title: string; start_date: string; end_date: string };

/** Parcours facturés en fin de parcours (tous, ou ceux de ces identifiants). */
export async function endBilledPrograms(supabase: SupabaseClient, programIds?: string[]): Promise<Map<string, EndProgram>> {
  let q = supabase.from('poec_programs').select('*');
  if (programIds) {
    if (!programIds.length) return new Map();
    q = q.in('id', programIds);
  }
  const { data } = await q.limit(2000);
  return new Map(((data as any[]) || []).filter((p) => billingModeOf(p) === 'fin_apprenant').map((p) => [p.id, { id: p.id, title: p.title, start_date: p.start_date, end_date: p.end_date }]));
}

/**
 * Sessions des parcours facturés à la fin, analysées :
 *  · deferred : tous leurs stagiaires validés sont du groupe → rien à facturer
 *    pour la session (facture par apprenant à la fin du parcours) ;
 *  · grafted : des stagiaires « greffés » (hors groupe) y sont → la session
 *    reste à facturer, pour eux seulement.
 */
async function analyse(supabase: SupabaseClient, sessions?: { id: string; poec_id?: string | null }[]) {
  const deferred = new Map<string, EndProgram>();
  const grafted = new Map<string, { program: EndProgram; names: string[] }>();
  let rows = sessions;
  if (!rows) {
    const { data } = await supabase.from('sessions').select('id, poec_id').not('poec_id', 'is', null).limit(5000);
    rows = (data as any[]) || [];
  }
  const withProgram = rows.filter((s) => s.poec_id);
  if (!withProgram.length) return { deferred, grafted };
  const progs = await endBilledPrograms(supabase, [...new Set(withProgram.map((s) => s.poec_id as string))]);
  const mine = withProgram.filter((s) => progs.has(s.poec_id as string));
  if (!mine.length) return { deferred, grafted };
  const sids = mine.map((s) => s.id);
  const pids = [...new Set(mine.map((s) => s.poec_id as string))];
  const links: any[] = [];
  for (let i = 0; i < sids.length; i += 150) {
    const { data } = await supabase.from('session_trainees').select('session_id, trainee_id, status, trainees(full_name)').in('session_id', sids.slice(i, i + 150)).eq('status', 'validee');
    links.push(...((data as any[]) || []));
  }
  const { data: members } = await supabase.from('poec_trainees').select('program_id, trainee_id').in('program_id', pids);
  const group = new Set(((members as any[]) || []).map((m) => `${m.program_id}|${m.trainee_id}`));
  for (const s of mine) {
    const p = progs.get(s.poec_id as string)!;
    const extra = links.filter((l) => l.session_id === s.id && !group.has(`${s.poec_id}|${l.trainee_id}`));
    if (extra.length) {
      const one = (v: any) => (Array.isArray(v) ? v[0] : v);
      grafted.set(s.id, { program: p, names: extra.map((l) => one(l.trainees)?.full_name || 'Stagiaire') });
    } else deferred.set(s.id, p);
  }
  return { deferred, grafted };
}

/** Sessions sans rien à facturer elles-mêmes (tous leurs stagiaires sont facturés avec le parcours). */
export async function deferredSessions(supabase: SupabaseClient, sessions?: { id: string; poec_id?: string | null }[]): Promise<Map<string, EndProgram>> {
  return (await analyse(supabase, sessions)).deferred;
}

/** Sessions d'un parcours facturé à la fin avec des stagiaires greffés (hors groupe) : à facturer pour eux. */
export async function graftedSessions(supabase: SupabaseClient, sessions?: { id: string; poec_id?: string | null }[]) {
  return (await analyse(supabase, sessions)).grafted;
}

export type ProgramBilling = EndProgram & {
  ended: boolean;
  trainees: { id: string; name: string; company: string | null; label: string | null; invoiceCompany: string | null; done: boolean; doneAt: string | null }[];
};

/** Parcours facturés en fin de parcours, avec leurs apprenants et leurs factures. */
export async function loadProgramBilling(supabase: SupabaseClient, today: string): Promise<{ programs: ProgramBilling[]; error?: string }> {
  const progs = [...(await endBilledPrograms(supabase)).values()];
  if (!progs.length) return { programs: [] };
  const ids = progs.map((p) => p.id);
  const [{ data: members }, inv] = await Promise.all([
    supabase.from('poec_trainees').select('program_id, trainee_id, trainees(full_name, first_name, last_name, company)').in('program_id', ids),
    supabase.from('program_invoices').select('*').in('program_id', ids),
  ]);
  const invoices = (inv.data as any[]) || [];
  const one = (v: any) => (Array.isArray(v) ? v[0] : v);
  return {
    error: inv.error ? 'Exécute d’abord la migration 84 (supabase/migration_phase84.sql) dans Supabase.' : undefined,
    programs: progs
      .map((p) => ({
        ...p,
        ended: p.end_date < today,
        trainees: ((members as any[]) || [])
          .filter((m) => m.program_id === p.id)
          .map((m) => {
            const t = one(m.trainees) || {};
            const i = invoices.find((x) => x.program_id === p.id && x.trainee_id === m.trainee_id);
            return {
              id: m.trainee_id as string,
              name: t.last_name ? `${String(t.last_name).toUpperCase()} ${t.first_name || ''}`.trim() : t.full_name || 'Apprenant',
              company: t.company || null,
              label: i?.label || null,
              invoiceCompany: i?.company || null,
              done: Boolean(i?.done),
              doneAt: i?.done_at || null,
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name, 'fr')),
      }))
      .sort((a, b) => a.end_date.localeCompare(b.end_date)),
  };
}
