'use client';

import { useState, useTransition } from 'react';
import { ScanSearch } from 'lucide-react';
import { digiformaProgressCheck } from '@/app/digiforma/actions';

/** Intégrations : vérifie ce que l'API Digiforma permet de suivre (émargements, satisfaction à chaud). */
export function DigiformaProgressCheck() {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, start] = useTransition();
  return (
    <div className="df-check">
      <button
        type="button"
        className="small"
        disabled={isPending}
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await digiformaProgressCheck();
            if (r.ok) setText(r.text);
            else setError(r.error);
          })
        }
      >
        <ScanSearch size={14} aria-hidden /> {isPending ? 'Analyse…' : 'Analyser l’API (émargements, satisfaction)'}
      </button>
      {error && <p role="alert" className="field-error">{error}</p>}
      {text && <pre className="df-check-out">{text}</pre>}
    </div>
  );
}
