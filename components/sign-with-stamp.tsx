'use client';

import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { ImageUp, PenLine, Stamp, X } from 'lucide-react';
import { SignaturePad, type SignaturePadHandle } from '@/components/signature-pad';
import { fileToPng } from '@/lib/image-png';

export type SignStampHandle = { get: () => { signature: string | null; stamp: string | null } };

/**
 * Signature au doigt OU image importée (signature scannée), et tampon
 * facultatif importé en image (JPEG / PNG). `defaultStamp` : cachet déjà
 * enregistré (CF Réseaux), proposé d'office.
 */
export const SignWithStamp = forwardRef<
  SignStampHandle,
  { height?: number; onReady?: (ready: boolean) => void; stampLabel?: string; defaultStamp?: string | null; withStamp?: boolean; allowStampOnly?: boolean }
>(function SignWithStamp({ height = 180, onReady, stampLabel = 'Tampon de l’entreprise', defaultStamp = null, withStamp = true, allowStampOnly = false }, ref) {
  const pad = useRef<SignaturePadHandle>(null);
  const [mode, setMode] = useState<'draw' | 'image' | 'stamp'>('draw');
  const [sigImg, setSigImg] = useState<string | null>(null);
  const [stamp, setStamp] = useState<string | null>(defaultStamp);
  const [error, setError] = useState<string | null>(null);

  useImperativeHandle(ref, () => ({
    get: () => ({ signature: mode === 'stamp' ? null : mode === 'image' ? sigImg : pad.current?.toDataURL() || null, stamp: withStamp ? stamp : null }),
  }));

  const pick = async (file: File | undefined, kind: 'sig' | 'stamp') => {
    if (!file) return;
    setError(null);
    try {
      const png = await fileToPng(file, kind === 'sig' ? 520 : 420);
      if (kind === 'sig') {
        setSigImg(png);
        onReady?.(true);
      } else {
        setStamp(png);
        if (mode === 'stamp') onReady?.(true);
      }
    } catch (e: any) {
      setError(e?.message || 'Image illisible.');
    }
  };

  return (
    <div className="sign-stamp">
      <div className="sign-mode" role="tablist" aria-label="Façon de signer">
        <button type="button" role="tab" aria-selected={mode === 'draw'} className={mode === 'draw' ? 'on' : ''} onClick={() => { setMode('draw'); onReady?.(false); }}>
          <PenLine size={14} aria-hidden /> Signer à l’écran
        </button>
        <button type="button" role="tab" aria-selected={mode === 'image'} className={mode === 'image' ? 'on' : ''} onClick={() => { setMode('image'); onReady?.(Boolean(sigImg)); }}>
          <ImageUp size={14} aria-hidden /> Importer une signature (image)
        </button>
        {allowStampOnly && withStamp && (
          <button type="button" role="tab" aria-selected={mode === 'stamp'} className={mode === 'stamp' ? 'on' : ''} onClick={() => { setMode('stamp'); onReady?.(Boolean(stamp)); }}>
            <Stamp size={14} aria-hidden /> Cachet seul
          </button>
        )}
      </div>

      {mode === 'stamp' ? (
        <p className="hint sign-stamp-only">Seul le cachet ci-dessous sera apposé, sans signature.</p>
      ) : mode === 'draw' ? (
        <SignaturePad ref={pad} height={height} onChange={(empty) => onReady?.(!empty)} />
      ) : (
        <label className="sign-drop">
          {sigImg ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={sigImg} alt="Signature importée" />
          ) : (
            <span><ImageUp size={22} aria-hidden /> Choisir l’image de la signature (JPEG ou PNG)</span>
          )}
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pick(e.target.files?.[0], 'sig')} />
        </label>
      )}

      {withStamp && (
      <div className="stamp-row">
        <span className="stamp-label"><Stamp size={14} aria-hidden /> {stampLabel} <small className="hint">(facultatif)</small></span>
        {stamp ? (
          <span className="stamp-preview">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={stamp} alt="Tampon" />
            <button type="button" className="small ghost" onClick={() => { setStamp(null); if (mode === 'stamp') onReady?.(false); }}>
              <X size={13} aria-hidden /> Retirer
            </button>
          </span>
        ) : null}
        <label className="btn small stamp-pick">
          <ImageUp size={14} aria-hidden /> {stamp ? 'Changer' : 'Ajouter un tampon'}
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pick(e.target.files?.[0], 'stamp')} />
        </label>
      </div>
      )}
      {error && <p role="alert" className="field-error">{error}</p>}
    </div>
  );
});
