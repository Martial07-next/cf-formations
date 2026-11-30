-- ============================================================
-- CF Réseaux · Migration Phase 81
--   Suivi Digiforma : ce qui reste à faire sur Digiforma pour chaque
--   session (émargements non signés par demi-journée, satisfaction à chaud),
--   relu par la synchronisation et affiché sur le planning et le dossier.
-- À exécuter dans Supabase > SQL Editor : nouvelle requête, coller, Ctrl+A, Run.
-- ============================================================

create table if not exists public.digiforma_progress (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  df_session_id text,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.digiforma_progress enable row level security;
drop policy if exists "digiforma_progress: read" on public.digiforma_progress;
create policy "digiforma_progress: read" on public.digiforma_progress for select using (public.is_member());
-- Écrit seulement par le serveur (synchronisation, bouton « Actualiser »).

notify pgrst, 'reload schema';
