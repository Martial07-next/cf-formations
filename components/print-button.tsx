'use client';

import { Printer } from 'lucide-react';

/** Bouton « Imprimer » (la page a sa mise en page d'impression). */
export function PrintButton({ label = 'Imprimer / PDF' }: { label?: string }) {
  return (
    <button type="button" className="btn primary small" onClick={() => window.print()}>
      <Printer size={15} aria-hidden /> {label}
    </button>
  );
}
