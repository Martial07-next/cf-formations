/**
 * Attestation de formation AIPR (migration 82) : par stagiaire, le numéro de
 * ticket de l'examen et le résultat ; pour la session, l'identifiant du centre,
 * la nature de l'action et les objectifs. Rempli par le formateur ou le bureau.
 */

export type AiprResult = 'favorable' | 'defavorable';
export type AiprTrainee = { ticket?: string; result?: AiprResult };
export type AiprData = {
  identifiant?: string;
  nature?: string;
  objectifs?: string;
  trainees?: Record<string, AiprTrainee>;
};

export const AIPR_NATURES = ['Action de formation', 'Bilan de compétences', 'Action de VAE', 'Action de formation par apprentissage'] as const;

export const AIPR_OBJECTIFS_DEFAUT = [
  'Acquérir les connaissances des règles à respecter lors des interventions à proximité des réseaux.',
  'Anticiper les situations dangereuses, organiser le travail, maîtriser les risques.',
].join('\n');

/** Formation AIPR : d'après son intitulé (session ou formation du catalogue). */
export function isAipr(...titles: (string | null | undefined)[]) {
  return titles.some((t) => /\baipr\b/i.test(t || ''));
}

/** Une attestation est prête : numéro de ticket et résultat renseignés. */
export function aiprReady(e: AiprTrainee | undefined) {
  return Boolean(e && String(e.ticket || '').trim() && (e.result === 'favorable' || e.result === 'defavorable'));
}

export function aiprDone(data: AiprData | null | undefined, traineeIds: string[]) {
  return traineeIds.length > 0 && traineeIds.every((id) => aiprReady(data?.trainees?.[id]));
}

/** Données propres : textes coupés, valeurs connues seulement. */
export function cleanAipr(raw: unknown): AiprData {
  const r = (raw || {}) as any;
  const trainees: Record<string, AiprTrainee> = {};
  for (const [id, v] of Object.entries((r.trainees as Record<string, any>) || {}).slice(0, 500)) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
    const ticket = String(v?.ticket || '').trim().slice(0, 40);
    const result = v?.result === 'favorable' || v?.result === 'defavorable' ? (v.result as AiprResult) : undefined;
    if (ticket || result) trainees[id] = { ...(ticket ? { ticket } : {}), ...(result ? { result } : {}) };
  }
  return {
    identifiant: String(r.identifiant || '').trim().slice(0, 80) || undefined,
    nature: AIPR_NATURES.includes(r.nature) ? r.nature : undefined,
    objectifs: String(r.objectifs || '').trim().slice(0, 2000) || undefined,
    trainees,
  };
}
