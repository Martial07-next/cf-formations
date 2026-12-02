-- ============================================================
-- CF Réseaux · Migration Phase 83
--   Conventions de stage : tampon (cachet) de l'entreprise d'accueil et de
--   CF Réseaux, importé en image (JPEG / PNG), posé à côté de la signature.
-- À exécuter dans Supabase > SQL Editor : nouvelle requête, coller, Ctrl+A, Run.
-- ============================================================

alter table public.poec_conventions add column if not exists company_stamp text;
alter table public.poec_conventions add column if not exists cf_stamp text;

notify pgrst, 'reload schema';
