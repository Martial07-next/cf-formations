'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FileBadge, ThumbsDown, ThumbsUp } from 'lucide-react';
import { saveAipr } from '@/app/dossier/actions';
import { AIPR_NATURES, AIPR_OBJECTIFS_DEFAUT, aiprDone, aiprReady, type AiprData, type AiprResult } from '@/lib/aipr';

export type AiprInfo = {
  data: AiprData | null;
  /** Identifiant utilisé sur la dernière session AIPR (proposé d'office). */
  lastIdentifiant: string | null;
  trainees: { id: string; name: string; company: string | null }[];
  title: string;
  startDate: string;
  endDate: string;
  hours: number;
  days: number;
  place: string | null;
  representant: string;
  agrement: string | null;
  cachet: string | null;
  legal: any;
};

/**
 * Attestation de formation AIPR : le formateur ou le bureau saisit, pour
 * chaque stagiaire, le numéro de ticket et le résultat ; pour la session,
 * l'identifiant, la nature de l'action et les objectifs. Enregistré tout seul.
 */
export function AiprEditor({ sessionId, info, canFill }: { sessionId: string; info: AiprInfo; canFill: boolean }) {
  const [data, setData] = useState<AiprData>(() => ({
    identifiant: info.data?.identifiant ?? info.lastIdentifiant ?? '',
    nature: info.data?.nature ?? AIPR_NATURES[0],
    objectifs: info.data?.objectifs ?? AIPR_OBJECTIFS_DEFAUT,
    trainees: info.data?.trainees || {},
  }));
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const first = useRef(true);
  const ids = info.trainees.map((t) => t.id);

  // Enregistrement automatique, 700 ms après la dernière saisie.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!canFill) return;
    if (timer.current) clearTimeout(timer.current);
    setState('saving');
    timer.current = setTimeout(async () => {
      const r = await saveAipr(sessionId, data, ids);
      if (r.ok) {
        setState('saved');
        setError(null);
      } else {
        setState('error');
        setError(r.error);
      }
    }, 700);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const setTrainee = (id: string, patch: { ticket?: string; result?: AiprResult }) =>
    setData((d) => ({ ...d, trainees: { ...(d.trainees || {}), [id]: { ...(d.trainees?.[id] || {}), ...patch } } }));
  const readyCount = info.trainees.filter((t) => aiprReady(data.trainees?.[t.id])).length;
  const done = aiprDone(data, ids);

  async function download(only?: string) {
    setBusy(only || 'all');
    setError(null);
    try {
      const list = info.trainees.filter((t) => (only ? t.id === only : aiprReady(data.trainees?.[t.id])));
      if (!list.length) throw new Error('Renseigne au moins un numéro de ticket et un résultat.');
      const m = await import('@/lib/pdf-fin-formation');
      const { downloadPdf } = await import('@/lib/pdf-dossier');
      const bytes = await m.buildAiprPdf({
        trainees: list,
        title: info.title,
        startDate: info.startDate,
        endDate: info.endDate,
        hours: info.hours,
        days: info.days,
        place: info.place,
        identifiant: data.identifiant || null,
        nature: data.nature || null,
        objectifs: data.objectifs || AIPR_OBJECTIFS_DEFAUT,
        entries: data.trainees || {},
        representant: info.representant,
        agrement: info.agrement,
        cachet: info.cachet,
        legal: info.legal,
      });
      downloadPdf(bytes, only ? `Attestation AIPR - ${list[0].name}.pdf` : `Attestations AIPR - ${info.title}.pdf`);
    } catch (e: any) {
      setError(e?.message || 'Génération impossible.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className={`panel aipr${done ? ' done' : ''}`} id="aipr">
      <div className="aipr-head">
        <h2>
          <FileBadge size={18} aria-hidden /> Attestations de formation AIPR
        </h2>
        <span className={`aipr-count${done ? ' ok' : ''}`}>
          {done ? <CheckCircle2 size={14} aria-hidden /> : null} {readyCount}/{info.trainees.length} prête{readyCount > 1 ? 's' : ''}
        </span>
        <span className="aipr-save hint" aria-live="polite">
          {state === 'saving' ? 'Enregistrement…' : state === 'saved' ? 'Enregistré' : ''}
        </span>
      </div>
      <p className="hint">Rempli par le formateur ou le bureau : numéro de ticket et résultat de chaque stagiaire, puis télécharge les attestations.</p>

      <div className="aipr-common">
        <label className="field">
          <span>Identifiant</span>
          <input className="input" value={data.identifiant || ''} disabled={!canFill} placeholder="Ex. Centre 1436" onChange={(e) => setData((d) => ({ ...d, identifiant: e.target.value }))} />
        </label>
        <label className="field">
          <span>Nature de l’action</span>
          <select className="input" value={data.nature || AIPR_NATURES[0]} disabled={!canFill} onChange={(e) => setData((d) => ({ ...d, nature: e.target.value }))}>
            {AIPR_NATURES.map((n) => (
              <option key={n} value={n}>{n}</option>
            ))}
          </select>
        </label>
        <label className="field aipr-obj">
          <span>Objectifs de la formation <small className="hint">(une ligne par objectif)</small></span>
          <textarea className="input" rows={3} value={data.objectifs || ''} disabled={!canFill} onChange={(e) => setData((d) => ({ ...d, objectifs: e.target.value }))} />
        </label>
      </div>

      {!info.trainees.length ? (
        <p className="empty">Aucun stagiaire validé sur la session.</p>
      ) : (
        <ul className="aipr-list">
          {info.trainees.map((t) => {
            const e = data.trainees?.[t.id] || {};
            const ok = aiprReady(e);
            return (
              <li key={t.id} className={ok ? 'ok' : ''}>
                <span className="aipr-name">
                  <strong>{t.name}</strong>
                  {t.company && <small className="hint">{t.company}</small>}
                </span>
                <input
                  className="input aipr-ticket"
                  value={e.ticket || ''}
                  disabled={!canFill}
                  placeholder="N° de ticket"
                  aria-label={`Numéro de ticket de ${t.name}`}
                  onChange={(ev) => setTrainee(t.id, { ticket: ev.target.value })}
                />
                <span className="aipr-result" role="radiogroup" aria-label={`Résultat de ${t.name}`}>
                  <button type="button" role="radio" aria-checked={e.result === 'favorable'} disabled={!canFill} className={e.result === 'favorable' ? 'on fav' : ''} onClick={() => setTrainee(t.id, { result: 'favorable' })}>
                    <ThumbsUp size={14} aria-hidden /> Favorable
                  </button>
                  <button type="button" role="radio" aria-checked={e.result === 'defavorable'} disabled={!canFill} className={e.result === 'defavorable' ? 'on def' : ''} onClick={() => setTrainee(t.id, { result: 'defavorable' })}>
                    <ThumbsDown size={14} aria-hidden /> Défavorable
                  </button>
                </span>
                <button type="button" className="small ghost" disabled={!ok || busy !== null} onClick={() => download(t.id)} title="Télécharger son attestation">
                  <Download size={14} aria-hidden /> PDF
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="aipr-foot">
        <button type="button" className="btn primary small" disabled={!readyCount || busy !== null} onClick={() => download()}>
          <Download size={14} aria-hidden /> {busy === 'all' ? 'Préparation…' : `Télécharger les attestations (${readyCount})`}
        </button>
        {error && <span role="alert" className="field-error">{error}</span>}
      </div>
    </section>
  );
}
