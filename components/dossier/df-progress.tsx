'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, CircleDashed, PenLine, Smile, UserRound } from 'lucide-react';
import { dfLive } from '@/lib/df-live-client';
import type { DigiformaProgress } from '@/lib/digiforma';

const dayFr = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const POLL_MS = 60_000;

/** « il y a 30 s », « il y a 4 min ». */
function ago(iso: string, now: number) {
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'à l’instant';
  const m = Math.round(s / 60);
  return m < 60 ? `il y a ${m} min` : `à ${new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })}`;
}

/**
 * Sous « Accès formateur Digiforma » : émargements (matin / après-midi, formateur)
 * et satisfaction à chaud, relus en direct sur Digiforma (toutes les minutes
 * tant que la page est ouverte). Quand tout est fait, la case « C'est fait sur
 * Digiforma » se coche toute seule.
 */
export function DfProgress({ sessionId, initial, live }: { sessionId: string; initial: DigiformaProgress | null; live: boolean }) {
  const router = useRouter();
  const [p, setP] = useState<DigiformaProgress | null>(initial);
  const [now, setNow] = useState(() => Date.now());
  const [reading, setReading] = useState(false);

  useEffect(() => {
    if (!live) return;
    let alive = true;
    const read = async () => {
      if (document.visibilityState !== 'visible') return;
      setReading(true);
      const r = await dfLive<{ ok: boolean; progress?: DigiformaProgress | null; checked?: boolean }>({ op: 'session', sessionId });
      if (!alive) return;
      setReading(false);
      if (r?.ok && r.progress) setP(r.progress);
      // Tout est fait : la case « C'est fait sur Digiforma » vient d'être cochée.
      if (r?.ok && r.checked) router.refresh();
    };
    read();
    const t = setInterval(read, POLL_MS);
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const onShow = () => document.visibilityState === 'visible' && read();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      alive = false;
      clearInterval(t);
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [sessionId, live]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!p) {
    return live ? (
      <div className="dfp">
        <div className="dfp-head">
          <span className="dfp-live" aria-hidden /> <strong>Digiforma en direct</strong>
          <span className="hint">lecture en cours…</span>
        </div>
      </div>
    ) : null;
  }
  const nothing = !p.signaturesAvailable && !p.satisfaction;
  if (nothing) return null;

  const days = [...new Set(p.halves.map((h) => h.day))];
  const sat = p.satisfaction;
  const satLeft = sat ? Math.max(0, sat.expected - sat.done) : 0;
  const signLeft = p.halves.reduce((n, h) => n + h.missing.length, 0);
  const trainerLeft = p.halves.filter((h) => h.trainerSigned === false).length;
  const allOk = p.halves.length > 0 && !signLeft && !trainerLeft && satLeft === 0;

  return (
    <div className={`dfp${allOk ? ' ok' : ''}`}>
      <div className="dfp-head">
        {live ? <span className={`dfp-live${reading ? ' reading' : ''}`} aria-hidden /> : <CheckCircle2 size={14} aria-hidden />}
        <strong>{live ? 'Digiforma en direct' : 'Digiforma'}</strong>
        <span className="hint">mis à jour {ago(p.checkedAt, now)}</span>
        {allOk ? (
          <span className="dfp-badge ok"><CheckCircle2 size={13} aria-hidden /> Tout est fait</span>
        ) : (
          <span className="dfp-badge todo">
            {[signLeft ? `${signLeft} signature${signLeft > 1 ? 's' : ''}` : '', trainerLeft ? `${trainerLeft} signature${trainerLeft > 1 ? 's' : ''} formateur` : '', satLeft ? `${satLeft} satisfaction${satLeft > 1 ? 's' : ''}` : ''].filter(Boolean).join(' · ') || 'à suivre'}
          </span>
        )}
      </div>

      {p.signaturesAvailable && (
        <div className="dfp-block">
          <span className="dfp-label"><PenLine size={13} aria-hidden /> Émargements</span>
          {!days.length ? (
            <p className="hint dfp-empty">Aucune demi-journée commencée.</p>
          ) : (
            <div className="dfp-days">
              {days.map((d) => (
                <div key={d} className="dfp-day">
                  <span className="dfp-date">{dayFr(d)}</span>
                  {(['matin', 'apres-midi'] as const).map((half) => {
                    const h = p.halves.find((x) => x.day === d && x.half === half);
                    if (!h) return <span key={half} className="dfp-half none">{half === 'matin' ? 'Matin' : 'Après-midi'} · à venir</span>;
                    const ok = !h.missing.length && h.trainerSigned !== false;
                    const signed = h.signed ?? h.expected - h.missing.length;
                    return (
                      <span
                        key={half}
                        className={`dfp-half ${ok ? 'ok' : h.current ? 'current' : 'ko'}`}
                        title={h.missing.length ? `Pas signé : ${h.missing.join(', ')}` : 'Tous les stagiaires ont signé'}
                      >
                        <span className="dfp-half-top">
                          {ok ? <CheckCircle2 size={13} aria-hidden /> : <CircleDashed size={13} aria-hidden />}
                          {half === 'matin' ? 'Matin' : 'Après-midi'}
                          {h.current && <em>en cours</em>}
                        </span>
                        <span className="dfp-count">
                          <b>{signed}/{h.expected}</b>
                          {h.trainerSigned != null && (
                            <span className={`dfp-tr ${h.trainerSigned ? 'ok' : 'ko'}`} title={h.trainerSigned ? 'Le formateur a signé' : 'Le formateur n’a pas signé'}>
                              <UserRound size={12} aria-hidden /> {h.trainerSigned ? '✓' : '✗'}
                            </span>
                          )}
                        </span>
                        {h.missing.length > 0 && <span className="dfp-missing">{h.missing.join(', ')}</span>}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {sat && sat.expected > 0 && (
        <div className="dfp-block">
          <span className="dfp-label"><Smile size={13} aria-hidden /> Satisfaction à chaud</span>
          <div className="dfp-sat">
            <span className="dfp-bar" aria-hidden>
              <span style={{ width: `${Math.round((sat.done / sat.expected) * 100)}%` }} />
            </span>
            <b>{sat.done}/{sat.expected}</b>
          </div>
          {satLeft > 0 && <span className="dfp-missing">Pas encore répondu : {sat.missing.join(', ')}</span>}
        </div>
      )}
    </div>
  );
}
