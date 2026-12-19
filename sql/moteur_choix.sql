-- ===== Choix du moteur IA principal (Cloudflare ou Gemini), réglable dans l'application administrateur =====
create table if not exists public.ia_reglages (
  cle text primary key,
  valeur text not null,
  maj timestamptz not null default now()
);
alter table public.ia_reglages enable row level security;
revoke all on public.ia_reglages from public, anon, authenticated;
insert into public.ia_reglages(cle, valeur) values ('moteur', 'cloudflare') on conflict (cle) do nothing;

-- Lecture par le serveur seulement (clé de service)
create or replace function public.ia_reglage_get(p_cle text) returns text
language sql security definer set search_path = public as $$
  select valeur from public.ia_reglages where cle = p_cle;
$$;
revoke all on function public.ia_reglage_get(text) from public, anon, authenticated;
grant execute on function public.ia_reglage_get(text) to service_role;

-- Lecture et changement par le compte administrateur seulement
create or replace function public.admin_moteur_get() returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return coalesce((select valeur from public.ia_reglages where cle = 'moteur'), 'cloudflare');
end $$;
create or replace function public.admin_moteur_set(p_valeur text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  if p_valeur not in ('cloudflare', 'gemini') then raise exception 'valeur invalide'; end if;
  insert into public.ia_reglages(cle, valeur, maj) values ('moteur', p_valeur, now())
    on conflict (cle) do update set valeur = excluded.valeur, maj = now();
  return p_valeur;
end $$;
revoke all on function public.admin_moteur_get() from public, anon;
revoke all on function public.admin_moteur_set(text) from public, anon;
grant execute on function public.admin_moteur_get() to authenticated;
grant execute on function public.admin_moteur_set(text) to authenticated;
