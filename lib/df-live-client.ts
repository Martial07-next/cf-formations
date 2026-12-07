/** Appels Digiforma en direct par fetch (en parallèle des server actions, voir app/api/digiforma/live). */
export async function dfLive<T = any>(body: { op: 'sync' | 'session' | 'planning'; sessionId?: string; ids?: string[] }): Promise<T | null> {
  try {
    const r = await fetch('/api/digiforma/live', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}
