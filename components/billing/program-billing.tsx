'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Clock, Route } from 'lucide-react';
import { setProgramInvoice } from '@/app/facturation/actions';
import type { ProgramBilling } from '@/lib/program-billing';

const fr = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Parcours facturés en fin de parcours : une facture par apprenant. Pour
 * chacun, le nom de la facture (Digiforma), l'entreprise et « Facturé ».
 */
export function ProgramBillingList({ programs, canBill }: { programs: ProgramBilling[]; canBill: boolean }) {
  if (!programs.length) return <p className="empty">Aucun parcours facturé en fin de parcours.</p>;
  return (
    <div className="pb-list">
      {programs.map((p) => (
        <ProgramCard key={p.id} p={p} canBill={canBill} />
      ))}
    </div>
  );
}

function ProgramCard({ p, canBill }: { p: ProgramBilling; canBill: boolean }) {
  const done = p.trainees.filter((t) => t.done).length;
  const all = p.trainees.length;
  const complete = all > 0 && done === all;
  return (
    <section className={`pb-card${complete ? ' done' : p.ended ? ' ready' : ''}`}>
      <header className="pb-head">
        <Route size={17} aria-hidden />
        <Link href={`/poec/${p.id}`} className="pb-title">{p.title}</Link>
        {complete ? (
          <span className="badge validee"><CheckCircle2 size={12} aria-hidden /> Tout est facturé</span>
        ) : p.ended ? (
          <span className="badge indisponible">À facturer · {all - done} apprenant{all - done > 1 ? 's' : ''}</span>
        ) : (
          <span className="badge en_attente"><Clock size={12} aria-hidden /> Fin le {fr(p.end_date)}</span>
        )}
        <span className="hint pb-count">{done}/{all} facturé{done > 1 ? 's' : ''}</span>
      </header>
      <p className="hint pb-intro">
        {p.ended ? 'Parcours terminé : une facture par apprenant pour tout le parcours.' : `Une facture par apprenant à la fin du parcours (${fr(p.end_date)}) : rien à facturer avant.`}
      </p>
      {all === 0 ? (
        <p className="hint">Aucun apprenant dans le groupe.</p>
      ) : (
        <ul className="pb-rows">
          {p.trainees.map((t) => (
            <Row key={t.id} programId={p.id} t={t} canBill={canBill} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ programId, t, canBill }: { programId: string; t: ProgramBilling['trainees'][number]; canBill: boolean }) {
  const router = useRouter();
  const [label, setLabel] = useState(t.label || '');
  const [company, setCompany] = useState(t.invoiceCompany || t.company || '');
  const [done, setDone] = useState(t.done);
  const [error, setError] = useState<string | null>(null);
  const [isPending, start] = useTransition();
  const save = (patch: { label?: string; company?: string; done?: boolean }) =>
    start(async () => {
      setError(null);
      const r = await setProgramInvoice(programId, t.id, patch);
      if (!r.ok) {
        setError(r.error);
        if (patch.done !== undefined) setDone(!patch.done);
      } else router.refresh();
    });
  return (
    <li className={done ? 'done' : ''}>
      <span className="pb-name">
        <strong>{t.name}</strong>
        {t.company && <small className="hint">{t.company}</small>}
      </span>
      <input
        className="input"
        value={label}
        disabled={!canBill || done}
        placeholder="Nom de la facture"
        aria-label={`Facture de ${t.name}`}
        onChange={(e) => setLabel(e.target.value)}
        onBlur={() => label !== (t.label || '') && save({ label })}
      />
      <input
        className="input"
        value={company}
        disabled={!canBill || done}
        placeholder="Entreprise facturée"
        aria-label={`Entreprise facturée pour ${t.name}`}
        onChange={(e) => setCompany(e.target.value)}
        onBlur={() => company !== (t.invoiceCompany || t.company || '') && save({ company })}
      />
      <label className={`check-line${done ? ' done' : ''}`}>
        <input
          type="checkbox"
          checked={done}
          disabled={!canBill || isPending}
          onChange={(e) => {
            setDone(e.target.checked);
            save({ done: e.target.checked, label, company });
          }}
        />
        Facturé
      </label>
      {error && <span role="alert" className="field-error pb-err">{error}</span>}
    </li>
  );
}
