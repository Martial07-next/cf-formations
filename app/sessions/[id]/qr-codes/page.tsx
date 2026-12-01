import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { staffOf } from '@/lib/session-staff';
import { loadExtranetQrs } from '@/lib/extranet-qr';
import { BackLink } from '@/components/back-link';
import { PrintButton } from '@/components/print-button';

export const metadata = { title: 'QR codes Digiforma · CF Réseaux' };

/**
 * Page à imprimer ou à projeter : le QR code d'accès à l'extranet Digiforma de
 * chaque stagiaire (émargement, satisfaction), avec son nom et prénom.
 */
export default async function QrCodesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!(await staffOf(id))) redirect(`/sessions/${id}`);
  const supabase = await createClient();
  const r = await loadExtranetQrs(supabase as any, id);

  return (
    <main>
      <section className="content qr-sheet-page">
        <div className="qr-sheet-tools no-print">
          <BackLink fallback={`/sessions/${id}`} />
          {r.ok && r.qrs.length > 0 && <PrintButton />}
        </div>
        {!r.ok ? (
          <p className="alert alert-error">{r.error}</p>
        ) : (
          <div className="qr-sheet">
            <header className="qr-sheet-head">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/logo-cf-reseaux.svg" alt="CF Réseaux" className="qr-sheet-logo" />
              <div>
                <h1>{r.title}</h1>
                <p>{r.period}</p>
              </div>
            </header>
            <p className="qr-sheet-help">Scanne ton QR code avec l’appareil photo de ton téléphone : tu arrives sur ton espace Digiforma pour <b>émarger</b> et répondre au <b>questionnaire de satisfaction</b>.</p>
            {!r.qrs.length ? (
              <p className="empty">Aucun stagiaire avec un accès extranet sur Digiforma pour cette session.</p>
            ) : (
              <ul className="qr-grid">
                {r.qrs.map((q) => (
                  <li key={q.url} className="qr-card">
                    <span className="qr-code" dangerouslySetInnerHTML={{ __html: q.svg }} />
                    <span className="qr-name">
                      <b>{q.lastName}</b>
                      <span>{q.firstName}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </main>
  );
}
