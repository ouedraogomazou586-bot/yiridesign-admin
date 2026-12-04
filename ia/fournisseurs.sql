-- ===== FOURNISSEURS : journal de qui fait quoi (à exécuter UNE SEULE FOIS dans Supabase > SQL Editor) =====
-- Aucune donnée personnelle : service, fournisseur, réussite, durée. Rien ne casse si ce script n'est pas exécuté.
create table if not exists public.ia_fournisseurs_log (
  id bigserial primary key,
  t timestamptz not null default now(),
  service text not null,
  fournisseur text not null,
  ok boolean not null,
  ms integer,
  secours boolean not null default false
);
create index if not exists ia_fournisseurs_log_t on public.ia_fournisseurs_log (t desc);
alter table public.ia_fournisseurs_log enable row level security;   -- aucune règle : personne ne lit directement

-- écriture : réservée à la fonction Supabase (clé de service)
create or replace function public.ia_prov_log(p_service text, p_fournisseur text, p_ok boolean, p_ms integer, p_secours boolean)
returns void language sql security definer set search_path = public as $$
  insert into public.ia_fournisseurs_log(service, fournisseur, ok, ms, secours)
  values (left(p_service, 40), left(p_fournisseur, 30), p_ok, p_ms, coalesce(p_secours, false));
$$;
revoke all on function public.ia_prov_log(text, text, boolean, integer, boolean) from public, anon, authenticated;
grant execute on function public.ia_prov_log(text, text, boolean, integer, boolean) to service_role;

-- lecture : réservée au compte administrateur connecté (les utilisateurs de l'application n'ont pas de compte)
create or replace function public.admin_fournisseurs()
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'service', x->>'fournisseur'), '[]'::jsonb) from (
    select jsonb_build_object(
      'service', service, 'fournisseur', fournisseur,
      'j1', count(*) filter (where t > now() - interval '1 day' and ok),
      'j7', count(*) filter (where t > now() - interval '7 days' and ok),
      'j30', count(*) filter (where ok),
      'secours7', count(*) filter (where t > now() - interval '7 days' and ok and secours),
      'echecs30', count(*) filter (where not ok),
      'ms', coalesce(round(avg(ms) filter (where ok))::int, 0),
      'derniere', max(t)
    ) as x
    from public.ia_fournisseurs_log
    where t > now() - interval '30 days'
    group by service, fournisseur
  ) q;
$$;
revoke all on function public.admin_fournisseurs() from public, anon;
grant execute on function public.admin_fournisseurs() to authenticated;
