-- ===== Limites des services gratuits par jour et par téléphone (à exécuter UNE SEULE FOIS dans Supabase > SQL Editor) =====
-- Réglables ensuite depuis l'application administrateur (onglet Fournisseurs). Aucune donnée personnelle.
create table if not exists public.gratuit_limites (
  kind text primary key check (kind in ('cf','scan','ocr','bg','corr','pdf')),
  max integer not null check (max between 1 and 200),
  maj timestamptz not null default now()
);
alter table public.gratuit_limites enable row level security;
revoke all on public.gratuit_limites from public, anon, authenticated;

-- Lecture par le serveur (clé de service uniquement)
create or replace function public.gratuit_limites_get()
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(kind, max), '{}'::jsonb) from public.gratuit_limites;
$$;
revoke all on function public.gratuit_limites_get() from public, anon, authenticated;
grant execute on function public.gratuit_limites_get() to service_role;

-- Lecture et écriture pour le compte administrateur connecté (les utilisateurs de l'application n'ont pas de compte)
create or replace function public.admin_gratuit_get()
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_object_agg(kind, max), '{}'::jsonb) from public.gratuit_limites;
$$;
create or replace function public.admin_gratuit_set(p_limites jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k text; v integer;
begin
  for k in select jsonb_object_keys(p_limites) loop
    if k not in ('cf','scan','ocr','bg','corr','pdf') then continue; end if;
    v := (p_limites ->> k)::integer;
    if v is null or v < 1 or v > 200 then raise exception 'limite invalide pour %', k; end if;
    insert into public.gratuit_limites(kind, max, maj) values (k, v, now())
      on conflict (kind) do update set max = excluded.max, maj = now();
  end loop;
  return (select coalesce(jsonb_object_agg(kind, max), '{}'::jsonb) from public.gratuit_limites);
end $$;
revoke all on function public.admin_gratuit_get() from public, anon;
revoke all on function public.admin_gratuit_set(jsonb) from public, anon;
grant execute on function public.admin_gratuit_get() to authenticated;
grant execute on function public.admin_gratuit_set(jsonb) to authenticated;
