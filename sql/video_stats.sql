-- ===== Statistiques des vidéos publicitaires (créées dans l'application) pour l'écran admin =====
-- À exécuter UNE SEULE FOIS dans Supabase : SQL Editor > New query > coller > Run.
create or replace function public.admin_video_stats(p_jours int default 30)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  select jsonb_build_object(
    'jours', p_jours,
    'totaux', (select jsonb_build_object(
        'videos', count(*),
        'personnes', count(distinct device))
      from public.events where e = 'vid_creee' and t > now() - make_interval(days => p_jours)),
    'par_mode', (select coalesce(jsonb_agg(x order by x->>'nom'), '[]'::jsonb) from (
        select jsonb_build_object('nom', split_part(d,'|',1), 'n', count(*)) x
        from public.events where e = 'vid_creee' and t > now() - make_interval(days => p_jours)
        group by split_part(d,'|',1)) s),
    'par_modele', (select coalesce(jsonb_agg(x order by x->>'nom'), '[]'::jsonb) from (
        select jsonb_build_object('nom', split_part(d,'|',2), 'n', count(*)) x
        from public.events where e = 'vid_creee' and t > now() - make_interval(days => p_jours)
        group by split_part(d,'|',2)) s),
    'par_jour', (select coalesce(jsonb_agg(x order by x->>'jour'), '[]'::jsonb) from (
        select jsonb_build_object('jour', date(t), 'n', count(*)) x
        from public.events where e = 'vid_creee' and t > now() - make_interval(days => p_jours)
        group by date(t)) s)
  ) into r;
  return r;
end $$;
revoke all on function public.admin_video_stats(int) from public, anon;
grant execute on function public.admin_video_stats(int) to authenticated;
