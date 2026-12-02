'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Receipt } from 'lucide-react';
import { setProgramBillingMode } from '@/app/facturation/actions';
import type { BillingMode } from '@/lib/program-billing';

/** Parcours : facturation par session, ou une facture par apprenant à la fin du parcours. */
export function ProgramBillingMode({ programId, mode, canEdit, isDefault }: { programId: string; mode: BillingMode; canEdit: boolean; isDefault: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState<BillingMode>(mode);
  const [error, setError] = useState<string | null>(null);
  const [isPending, start] = useTransition();
  const pick = (m: BillingMode) => {
    if (m === value) return;
    const prev = value;
    setValue(m);
    start(async () => {
      setError(null);
      const r = await setProgramBillingMode(programId, m);
      if (!r.ok) {
        setError(r.error);
        setValue(prev);
      } else router.refresh();
    });
  };
  return (
    <section className="panel pbm">
      <h2><Receipt size={18} aria-hidden /> Facturation</h2>
      <div className="pbm-options" role="radiogroup" aria-label="Façon de facturer le parcours">
        <button type="button" role="radio" aria-checked={value === 'fin_apprenant'} className={value === 'fin_apprenant' ? 'on' : ''} disabled={!canEdit || isPending} onClick={() => pick('fin_apprenant')}>
          <strong>Une facture par apprenant, à la fin du parcours</strong>
          <span>Les sessions ne sont pas « à facturer » une par une. À la fin, Facturation › Parcours (fin) liste les apprenants.</span>
        </button>
        <button type="button" role="radio" aria-checked={value === 'session'} className={value === 'session' ? 'on' : ''} disabled={!canEdit || isPending} onClick={() => pick('session')}>
          <strong>Facturer chaque session</strong>
          <span>Chaque session terminée passe « à facturer », comme une session classique.</span>
        </button>
      </div>
      {isDefault && <p className="hint" style={{ margin: '8px 0 0' }}>Réglage automatique{value === 'fin_apprenant' ? ' (parcours GEIQ)' : ''} : tu peux le changer.</p>}
      {error && <p role="alert" className="field-error">{error}</p>}
    </section>
  );
}
