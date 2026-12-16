-- ===== Cloudflare : suivi par jour (à exécuter UNE SEULE FOIS dans Supabase > SQL Editor) =====
-- Compte, jour par jour (heure UTC, comme la remise à zéro de Cloudflare), les images et textes réussis et les échecs.
-- Aucune donnée personnelle. Lecture réservée au compte administrateur connecté.
create or replace function public.admin_cf_jours()
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'jour' desc), '[]'::jsonb) from (
    select jsonb_build_object(
      'jour', ((t at time zone 'utc')::date)::text,
      'images', count(*) filter (where service = 'cf_image' and ok),
      'textes', count(*) filter (where service = 'cf_texte' and ok),
      'echecs', count(*) filter (where not ok)
    ) as x
    from public.ia_fournisseurs_log
    where service in ('cf_image', 'cf_texte') and t > now() - interval '8 days'
    group by (t at time zone 'utc')::date
  ) q;
$$;
revoke all on function public.admin_cf_jours() from public, anon;
grant execute on function public.admin_cf_jours() to authenticated;
