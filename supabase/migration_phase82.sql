-- ============================================================
-- CF Réseaux · Migration Phase 82
--   Attestation de formation AIPR : numéro de ticket, identifiant, nature
--   de l'action, objectifs et résultat (favorable / défavorable) par
--   stagiaire, remplis par le formateur ou le bureau (fiche « aipr »).
-- À exécuter dans Supabase > SQL Editor : nouvelle requête, coller, Ctrl+A, Run.
-- ============================================================

alter table public.session_forms drop constraint if exists session_forms_kind_check;
alter table public.session_forms add constraint session_forms_kind_check
  check (kind in ('tour_de_table', 'appreciation', 'digiforma', 'reussite', 'habilitation', 'irve_grille', 'maint_grille', 'certificat', 'aipr'));

notify pgrst, 'reload schema';
