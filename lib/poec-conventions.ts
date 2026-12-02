import type { SupabaseClient } from '@supabase/supabase-js';
import { newToken } from '@/lib/poec';

/**
 * Crée les conventions de stage manquantes d'un parcours : une par stagiaire
 * du groupe et par période de stage (ajoutée à la main ou par Digiforma).
 * Renvoie le nombre créé, ou l'erreur (jamais ignorée).
 */
export async function ensureConventions(supabase: SupabaseClient, programId: string): Promise<{ created: number; error?: string }> {
  const [{ data: program }, { data: periods, error: pErr }, { data: members, error: mErr }, { data: existing, error: eErr }] = await Promise.all([
    supabase.from('poec_programs').select('pedagogical_tutor').eq('id', programId).maybeSingle(),
    supabase.from('poec_periods').select('id').eq('program_id', programId),
    supabase.from('poec_trainees').select('trainee_id, address').eq('program_id', programId),
    supabase.from('poec_conventions').select('period_id, trainee_id').eq('program_id', programId),
  ]);
  const readErr = pErr || mErr || eErr;
  if (readErr) return { created: 0, error: readErr.message };
  const have = new Set(((existing as any[]) || []).map((e) => `${e.period_id}|${e.trainee_id}`));
  const rows = ((periods as any[]) || []).flatMap((p) =>
    ((members as any[]) || [])
      .filter((m) => !have.has(`${p.id}|${m.trainee_id}`))
      .map((m) => ({
        program_id: programId,
        period_id: p.id,
        trainee_id: m.trainee_id,
        trainee_address: m.address || null,
        pedagogical_tutor: (program as any)?.pedagogical_tutor || null,
        company_token: newToken(),
        trainee_token: newToken(),
      }))
  );
  if (!rows.length) return { created: 0 };
  const { error } = await supabase.from('poec_conventions').insert(rows);
  return error ? { created: 0, error: error.message } : { created: rows.length };
}
