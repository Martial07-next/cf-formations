/**
 * Image importée (signature scannée, tampon) → PNG en data URL, réduite pour
 * rester légère. Navigateur seulement.
 */
export async function fileToPng(file: File, max = 520): Promise<string> {
  if (!/^image\/(png|jpe?g|webp|gif|bmp)$/i.test(file.type)) throw new Error('Choisis une image (JPEG ou PNG).');
  if (file.size > 12 * 1024 * 1024) throw new Error('Image trop lourde (12 Mo au plus).');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, ko) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => ko(new Error('Image illisible.'));
      i.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Tampon / cachet accepté : image PNG ou JPEG en data URL, de taille raisonnable. */
export function validStamp(v: unknown): v is string {
  return typeof v === 'string' && /^data:image\/(png|jpeg|jpg);base64,[A-Za-z0-9+/=]+$/.test(v) && v.length > 200 && v.length < 900_000;
}
