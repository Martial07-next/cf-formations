-- ============================================================
-- CF Réseaux · Migration Phase 84
--   Facturation d'un parcours en fin de parcours, une facture par apprenant
--   (GEIQ par défaut, réglable sur chaque parcours). Ses sessions ne sont
--   plus « à facturer » une par une.
-- À exécuter dans Supabase > SQL Editor : nouvelle requête, coller, Ctrl+A, Run.
-- ============================================================

-- 'session' : chaque session se facture ; 'fin_apprenant' : une facture par apprenant à la fin.
-- Vide : GEIQ → fin_apprenant, sinon session.
alter table public.poec_programs add column if not exists billing_mode text;
alter table public.poec_programs drop constraint if exists poec_programs_billing_mode_check;
alter table public.poec_programs add constraint poec_programs_billing_mode_check check (billing_mode is null or billing_mode in ('session', 'fin_apprenant'));

create table if not exists public.program_invoices (
  program_id uuid not null references public.poec_programs(id) on delete cascade,
  trainee_id uuid not null references public.trainees(id) on delete cascade,
  label text,                -- nom / numéro de la facture (Digiforma)
  company text,              -- entreprise facturée
  done boolean not null default false,
  done_at timestamptz,
  done_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (program_id, trainee_id)
);

alter table public.program_invoices enable row level security;
drop policy if exists "program_invoices: read" on public.program_invoices;
drop policy if exists "program_invoices: write" on public.program_invoices;
create policy "program_invoices: read" on public.program_invoices for select using (public.is_billing() or public.can_manage());
create policy "program_invoices: write" on public.program_invoices for all using (public.is_billing()) with check (public.is_billing());

notify pgrst, 'reload schema';
