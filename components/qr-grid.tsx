'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';

type Qr = { url: string; svg: string; firstName: string; lastName: string };

/**
 * Grille des QR codes Digiforma : un clic agrandit le QR code en plein écran
 * (pour le scanner de loin). Flèches ← → pour passer au suivant, Échap pour fermer.
 */
export function QrGrid({ qrs }: { qrs: Qr[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const move = useCallback((d: number) => setOpen((i) => (i === null ? i : (i + d + qrs.length) % qrs.length)), [qrs.length]);

  useEffect(() => {
    if (open === null) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight') move(1);
      if (e.key === 'ArrowLeft') move(-1);
    };
    window.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', key);
      document.body.style.overflow = '';
    };
  }, [open, close, move]);

  const q = open !== null ? qrs[open] : null;
  return (
    <>
      <ul className="qr-grid">
        {qrs.map((x, i) => (
          <li key={x.url} className="qr-card">
            <button type="button" className="qr-zoom-btn" onClick={() => setOpen(i)} aria-label={`Agrandir le QR code de ${x.firstName} ${x.lastName}`} title="Cliquer pour agrandir">
              <span className="qr-code" dangerouslySetInnerHTML={{ __html: x.svg }} />
            </button>
            <span className="qr-name">
              <b>{x.lastName}</b>
              <span>{x.firstName}</span>
            </span>
          </li>
        ))}
      </ul>
      {q && (
        <div className="qr-zoom" role="dialog" aria-modal="true" aria-label={`QR code de ${q.firstName} ${q.lastName}`} onClick={close}>
          <button type="button" className="qr-zoom-close" aria-label="Fermer" onClick={close}>
            <X size={26} />
          </button>
          {qrs.length > 1 && (
            <button type="button" className="qr-zoom-nav prev" aria-label="QR code précédent" onClick={(e) => (e.stopPropagation(), move(-1))}>
              <ChevronLeft size={34} />
            </button>
          )}
          <div className="qr-zoom-card" onClick={(e) => e.stopPropagation()}>
            <span className="qr-zoom-code" dangerouslySetInnerHTML={{ __html: q.svg }} />
            <span className="qr-zoom-name">
              <b>{q.lastName}</b> {q.firstName}
            </span>
            {qrs.length > 1 && <span className="qr-zoom-count">{(open ?? 0) + 1} / {qrs.length}</span>}
          </div>
          {qrs.length > 1 && (
            <button type="button" className="qr-zoom-nav next" aria-label="QR code suivant" onClick={(e) => (e.stopPropagation(), move(1))}>
              <ChevronRight size={34} />
            </button>
          )}
        </div>
      )}
    </>
  );
}
