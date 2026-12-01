'use client';

import { useEffect } from 'react';
import { AlertTriangle, RotateCcw, ArrowLeft } from 'lucide-react';

/**
 * Erreur pendant le chargement d'une page : message clair au lieu de l'écran
 * « Application error ». Le code (digest) permet de retrouver l'erreur dans Vercel.
 */
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main>
      <section className="content">
        <div className="page-error" role="alert">
          <AlertTriangle size={28} aria-hidden />
          <h1>Cette page n’a pas pu se charger</h1>
          <p>Une erreur est survenue côté serveur. Réessaie ; si ça recommence, envoie ce code à Martial.</p>
          {error.digest && <code>Code : {error.digest}</code>}
          <div className="page-error-actions">
            <button type="button" className="btn primary" onClick={() => reset()}>
              <RotateCcw size={15} aria-hidden /> Réessayer
            </button>
            <button type="button" className="btn" onClick={() => history.back()}>
              <ArrowLeft size={15} aria-hidden /> Retour
            </button>
          </div>
        </div>
      </section>
    </main>
  );
}
