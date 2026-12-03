import type { SupabaseClient } from '@supabase/supabase-js';
import { DF_NONE, readDfLinks } from '@/lib/digiforma-links';

const one = (v: any) => (Array.isArray(v) ? v[0] ?? null : v ?? null);

/**
 * Lien « Accès formateur Digiforma » posé tout seul : si la session n'a pas
 * encore de lien et que son formateur porte le même nom (ou le même e-mail)
 * qu'un intervenant de la session Digiforma, son lien d'accès est ajouté.
 * Ne remplace jamais un lien saisi ni « Pas de lien pour cette session ».
 */
export async function autoTrainerLink(supabase: SupabaseClient, sessionId: string): Promise<'added' | 'skip'> {
  if (!process.env.DIGIFORMA_API_TOKEN) return 'skip';
  try {
    let { data: s, error } = await supabase
      .from('sessions')
      .select('id, digiforma_ref, digiforma_docs_url, digiforma_links, trainer_id, trainers(full_name, email)')
      .eq('id', sessionId)
      .maybeSingle();
    const noLinksCol = Boolean(error);
    if (error) ({ data: s } = await supabase.from('sessions').select('id, digiforma_ref, digiforma_docs_url, trainer_id, trainers(full_name, email)').eq('id', sessionId).maybeSingle());
    if (!s || !(s as any).trainer_id) return 'skip';
    if (String((s as any).digiforma_docs_url || '').trim() === DF_NONE || readDfLinks(s as any).length) return 'skip';
    const trainer = one((s as any).trainers);
    if (!trainer?.full_name && !trainer?.email) return 'skip';

    const { dfIdsOf } = await import('@/lib/digiforma-progress');
    const dfId = (await dfIdsOf(supabase, [s as any])).get(sessionId);
    if (!dfId) return 'skip';
    const { digiformaInstructorLinks } = await import('@/lib/digiforma');
    const res = await digiformaInstructorLinks(dfId);
    if (!res.available || !res.links.length) return 'skip';

    const { personWords } = await import('@/lib/digiforma-place');
    const mail = String(trainer.email || '').trim().toLowerCase();
    const words = trainer.full_name ? personWords(trainer.full_name) : '';
    const byMail = mail ? res.links.filter((l) => (l.email || '').trim().toLowerCase() === mail) : [];
    const byName = words ? res.links.filter((l) => l.name && personWords(l.name) === words) : [];
    const hit = byMail.length === 1 ? byMail[0] : byName.length === 1 ? byName[0] : null;
    if (!hit || SESSION_EXTRANET_RE.test(hit.url)) return 'skip';

    const link = { id: 'main', label: 'Session Digiforma', url: hit.url, audience: 'all' };
    const { error: e1 } = noLinksCol
      ? await supabase.from('sessions').update({ digiforma_docs_url: hit.url }).eq('id', sessionId)
      : await supabase.from('sessions').update({ digiforma_links: [link], digiforma_docs_url: hit.url }).eq('id', sessionId);
    return e1 ? 'skip' : 'added';
  } catch {
    return 'skip';
  }
}

/**
 * Au passage de la synchronisation : sessions en cours ou à venir (30 jours)
 * avec un formateur mais sans lien Digiforma. Quelques-unes à chaque fois.
 */
/** Lien extranet de la session (…digiforma.net/ts/123) posé par erreur à la place du lien formateur. */
export const SESSION_EXTRANET_RE = /^https:\/\/[a-z0-9-]+\.digiforma\.net\/ts\/\d+\/?$/i;

async function purgeSessionExtranet(supabase: SupabaseClient) {
  const { data } = await supabase.from('sessions').select('id, digiforma_docs_url, digiforma_links').like('digiforma_docs_url', '%digiforma.net/ts/%').limit(200);
  for (const s of (data as any[]) || []) {
    const links = readDfLinks(s);
    if (!SESSION_EXTRANET_RE.test(String(s.digiforma_docs_url || '').trim()) || links.length > 1) continue;
    await supabase.from('sessions').update({ digiforma_links: null, digiforma_docs_url: null }).eq('id', s.id);
  }
}

export async function fillTrainerLinks(supabase: SupabaseClient, max = 4): Promise<number> {
  await purgeSessionExtranet(supabase).catch(() => {});
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const soon = new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10);
  const { data } = await supabase
    .from('sessions')
    .select('id, digiforma_docs_url')
    .not('trainer_id', 'is', null)
    .gte('end_at', `${today}T00:00:00`)
    .lte('start_at', `${soon}T23:59:59`)
    .or('digiforma_docs_url.is.null,digiforma_docs_url.eq.')
    .order('start_at')
    .limit(60);
  // Tirées au hasard : une session jamais reconnue ne bloque pas les suivantes.
  const pickList = ((data as any[]) || []).sort(() => Math.random() - 0.5).slice(0, max);
  let added = 0;
  for (const s of pickList) if ((await autoTrainerLink(supabase, s.id)) === 'added') added++;
  return added;
}
