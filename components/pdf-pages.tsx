'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Aperçu d'un PDF page par page (pdf.js, rendu en images) : fonctionne sur
 * tous les navigateurs, téléphone compris, sans lecteur PDF intégré.
 */
export function PdfPages({ bytes }: { bytes: Uint8Array }) {
  const box = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const urls: string[] = [];
    (async () => {
      try {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        const pdf = await pdfjs.getDocument({ data: bytes.slice(0) }).promise;
        const width = Math.min(900, (box.current?.clientWidth || 800) - 24);
        const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2.5);
        for (let i = 1; i <= pdf.numPages && alive; i++) {
          const page = await pdf.getPage(i);
          const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width * ratio);
          canvas.height = Math.floor(viewport.height * ratio);
          const ctx = canvas.getContext('2d')!;
          ctx.scale(ratio, ratio);
          await page.render({ canvasContext: ctx, viewport }).promise;
          const blob: Blob = await new Promise((ok) => canvas.toBlob((b) => ok(b!), 'image/png'));
          const url = URL.createObjectURL(blob);
          urls.push(url);
          if (alive) setPages((p) => [...p, url]);
        }
      } catch (e: any) {
        if (alive) setError(e?.message || 'Aperçu impossible : télécharge le PDF.');
      }
    })();
    return () => {
      alive = false;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [bytes]);

  return (
    <div ref={box} className="pdf-pages">
      {error && <p className="field-error">{error}</p>}
      {!pages.length && !error && <p className="hint pdf-pages-wait">Préparation de l’aperçu…</p>}
      {pages.map((u, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={u} src={u} alt={`Page ${i + 1}`} className="pdf-page" />
      ))}
    </div>
  );
}
