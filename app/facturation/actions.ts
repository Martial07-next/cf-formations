'use server';

import { revalidatePath } from 'next/cache';
import { createClient, getCurrentProfile } from '@/lib/supabase/server';
import { requireAdmin, FORBIDDEN } from '@/lib/auth';

type Result = { ok: true } | { ok: false; error: string };

const MIGRATION = 'Exécute d’abord la migration 30 (supabase/migration_phase30.sql) dans Supabase.';
const ONLY_BILLING = 'Seul le compte Facturation peut faire cette action.';

async function requireBilling() {
  const p = await getCurrentProfile();
  return p?.can_invoice ? p : null;
}

function refresh(sessionId: string) {
  revalidatePath(`/sessions/${sessionId}`);
  revalidatePath('/facturation');
  revalidatePath('/');
}

/** Ajoute une facture (nom donné dans Digiforma, entreprise) à la session. */
export async function addInvoice(sessionId: string, input: { label: string; company: string }): Promise<Result> {
  if (!(await requireBilling())) return { ok: false, error: ONLY_BILLING };
  const label = String(input.label || '').trim().slice(0, 120);
  if (!label) return { ok: false, error: 'Indique le nom de la facture.' };
  const supabase = await createClient();
  const { error } = await supabase.from('session_invoices').insert({
    session_id: sessionId,
    label,
    company: String(input.company || '').trim().slice(0, 160) || null,
  });
  if (error) return { ok: false, error: MIGRATION };
  refresh(sessionId);
  return { ok: true };
}

export async function deleteInvoice(sessionId: string, id: string): Promise<Result> {
  if (!(await requireBilling())) return { ok: false, error: ONLY_BILLING };
  const supabase = await createClient();
  const { error } = await supabase.from('session_invoices').delete().eq('id', id).eq('session_id', sessionId);
  if (error) return { ok: false, error: error.message };
  refresh(sessionId);
  return { ok: true };
}

/** « Facturation faite » : au moins une facture nommée ; complète le dossier de la session. */
export async function setBillingDone(sessionId: string, done: boolean, note?: string): Promise<Result> {
  const me = await requireBilling();
  if (!me) return { ok: false, error: ONLY_BILLING };
  const supabase = await createClient();
  if (done) {
    const { count } = await supabase.from('session_invoices').select('id', { count: 'exact', head: true }).eq('session_id', sessionId);
    if (!count) return { ok: false, error: 'Ajoute d’abord le nom de la facture.' };
  }
  const { error } = await supabase
    .from('sessions')
    .update({
      billing_done: done,
      billing_done_at: done ? new Date().toISOString() : null,
      billing_done_by: done ? me.id : null,
      ...(note !== undefined ? { billing_note: note.trim().slice(0, 400) || null } : {}),
    })
    .eq('id', sessionId);
  if (error) return { ok: false, error: /facturation|Facturation/.test(error.message) ? error.message : MIGRATION };
  refresh(sessionId);
  return { ok: true };
}

/** Administrateur : donne ou retire l'accès Facturation à un compte. */
export async function setBillingAccess(userId: string, enabled: boolean): Promise<Result> {
  if (!(await requireAdmin())) return FORBIDDEN;
  const supabase = await createClient();
  const { error } = await supabase.from('profiles').update({ can_invoice: enabled }).eq('id', userId);
  if (error) return { ok: false, error: MIGRATION };
  revalidatePath('/administration');
  return { ok: true };
}

const MIGRATION_84 = 'Exécute d’abord la migration 84 (supabase/migration_phase84.sql) dans Supabase.';

/** Parcours facturé en fin de parcours : facture d'un apprenant (nom, entreprise, faite ou non). */
export async function setProgramInvoice(
  programId: string,
  traineeId: string,
  input: { label?: string | null; company?: string | null; done?: boolean }
): Promise<Result> {
  const me = await requireBilling();
  if (!me) return { ok: false, error: ONLY_BILLING };
  const supabase = await createClient();
  const { data: cur } = await supabase.from('program_invoices').select('*').eq('program_id', programId).eq('trainee_id', traineeId).maybeSingle();
  const label = input.label !== undefined ? String(input.label || '').trim().slice(0, 120) || null : (cur as any)?.label ?? null;
  const company = input.company !== undefined ? String(input.company || '').trim().slice(0, 160) || null : (cur as any)?.company ?? null;
  const done = input.done !== undefined ? input.done : Boolean((cur as any)?.done);
  if (done && !label) return { ok: false, error: 'Indique d’abord le nom de la facture.' };
  const now = new Date().toISOString();
  const { error } = await supabase.from('program_invoices').upsert(
    { program_id: programId, trainee_id: traineeId, label, company, done, done_at: done ? (cur as any)?.done_at || now : null, done_by: done ? me.id : null, updated_at: now },
    { onConflict: 'program_id,trainee_id' }
  );
  if (error) return { ok: false, error: /program_invoices|schema cache|does not exist/i.test(error.message) ? MIGRATION_84 : error.message };
  revalidatePath('/facturation');
  revalidatePath(`/poec/${programId}`);
  revalidatePath('/');
  return { ok: true };
}

/** Parcours : facturation par session, ou une facture par apprenant à la fin (bureau, administrateur, Facturation). */
export async function setProgramBillingMode(programId: string, mode: 'session' | 'fin_apprenant'): Promise<Result> {
  const p = await getCurrentProfile();
  if (!p || (!p.can_invoice && !['admin', 'bureau'].includes(p.role))) return FORBIDDEN;
  if (mode !== 'session' && mode !== 'fin_apprenant') return { ok: false, error: 'Mode inconnu.' };
  const supabase = await createClient();
  const { error } = await supabase.from('poec_programs').update({ billing_mode: mode }).eq('id', programId);
  if (error) return { ok: false, error: /billing_mode|schema cache/i.test(error.message) ? MIGRATION_84 : error.message };
  revalidatePath(`/poec/${programId}`);
  revalidatePath('/facturation');
  revalidatePath('/');
  return { ok: true };
}
