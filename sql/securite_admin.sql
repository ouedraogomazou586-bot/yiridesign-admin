-- Sécurité : seules les personnes de la table admins peuvent appeler les fonctions admin.
-- 1) Garde is_admin() ajoutée aux 5 fonctions qui n'en avaient pas.
-- 2) Retrait du droit d'exécution pour le public (anon) sur les fonctions admin_*.

create or replace function public.admin_cf_jours() returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return (select coalesce(jsonb_agg(x order by x->>'jour' desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'jour', ((t at time zone 'utc')::date)::text,
      'images', count(*) filter (where service = 'cf_image' and ok),
      'textes', count(*) filter (where service = 'cf_texte' and ok),
      'echecs', count(*) filter (where not ok)) as x
    from public.ia_fournisseurs_log
    where service in ('cf_image','cf_texte') and t > now() - interval '8 days'
    group by (t at time zone 'utc')::date) q);
end $$;

create or replace function public.admin_fournisseurs() returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(q) order by q.service, q.fournisseur), '[]'::jsonb) from (
    select service, fournisseur,
      count(*) filter (where t > now() - interval '1 day' and ok) as j1,
      count(*) filter (where t > now() - interval '7 days' and ok) as j7,
      count(*) filter (where ok) as j30,
      count(*) filter (where t > now() - interval '7 days' and ok and secours) as secours7,
      count(*) filter (where not ok) as echecs30,
      coalesce(round(avg(ms) filter (where ok))::int, 0) as ms,
      max(t) as derniere
    from public.ia_fournisseurs_log where t > now() - interval '30 days'
    group by service, fournisseur) q);
end $$;

create or replace function public.admin_rembourses(p_jours integer default 30) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'motif', motif, 'le', rembourse_le) order by rembourse_le desc), '[]'::jsonb)
    from (select * from public.ia_rid where rembourse and rembourse_le > now() - make_interval(days => p_jours) order by rembourse_le desc limit 50) t);
end $$;

create or replace function public.admin_gratuit_get() returns jsonb
language plpgsql security definer set search_path to 'public' as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return (select coalesce(jsonb_object_agg(kind, max), '{}'::jsonb) from public.gratuit_limites);
end $$;

create or replace function public.admin_gratuit_set(p_limites jsonb) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare k text; v integer;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  for k in select jsonb_object_keys(p_limites) loop
    if k not in ('cf','scan','ocr','bg','corr','pdf') then continue; end if;
    v := (p_limites ->> k)::integer;
    if v is null or v < 1 or v > 200 then raise exception 'limite invalide pour %', k; end if;
    insert into public.gratuit_limites(kind, max, maj) values (k, v, now())
      on conflict (kind) do update set max = excluded.max, maj = now();
  end loop;
  return (select coalesce(jsonb_object_agg(kind, max), '{}'::jsonb) from public.gratuit_limites);
end $$;

-- Le public (non connecté) n'a aucune raison d'appeler une fonction admin
do $$ declare r record; begin
  for r in select p.oid::regprocedure as f from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like 'admin\_%' loop
    execute format('revoke execute on function %s from public, anon', r.f);
  end loop;
end $$;
