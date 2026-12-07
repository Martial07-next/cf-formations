import { NextResponse } from 'next/server';
import { autoSyncDigiforma, liveDigiformaProgress, livePlanningProgress } from '@/app/digiforma/actions';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Synchronisation Digiforma et suivi en direct, appelés par fetch (et non en
 * « server action ») : Next.js exécute les server actions d'un onglet l'une
 * après l'autre, une synchronisation de 25 s bloquait donc chaque
 * enregistrement. Ici, ça tourne à côté sans rien retarder.
 * Les droits sont vérifiés dans chaque fonction appelée.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { op?: string; sessionId?: string; ids?: string[] };
  const no = { headers: { 'Cache-Control': 'private, no-store' } };
  try {
    if (body.op === 'sync') return NextResponse.json(await autoSyncDigiforma(), no);
    if (body.op === 'session' && typeof body.sessionId === 'string') return NextResponse.json(await liveDigiformaProgress(body.sessionId), no);
    if (body.op === 'planning' && Array.isArray(body.ids)) return NextResponse.json(await livePlanningProgress(body.ids.map(String).slice(0, 200)), no);
  } catch {
    return NextResponse.json({ ok: false, error: 'Digiforma indisponible.' }, { status: 200, ...no });
  }
  return NextResponse.json({ ok: false, error: 'Requête inconnue.' }, { status: 400, ...no });
}
