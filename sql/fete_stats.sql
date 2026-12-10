-- ===== Statistiques des fêtes (affiche, partage, vidéo) pour l'écran admin =====
-- À exécuter UNE SEULE FOIS dans Supabase : SQL Editor > New query > coller > Run.
create or replace function public.admin_fete_stats(p_jours int default 30)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  select jsonb_build_object(
    'jours', p_jours,
    'totaux', (select jsonb_build_object(
        'personnes', count(distinct device) filter (where e='fete_ouvre'),
        'venues_par_lien', count(distinct device) filter (where e='fete_ouvre' and d like '%|lien'),
        'affiches', count(*) filter (where e='fete_affiche'),
        'videos', count(*) filter (where e='fete_video'),
        'videos_h264', count(*) filter (where e='fete_video' and d like '%|h264'),
        'formats_carres', count(*) filter (where e='fete_carre'),
        'partages_statut', count(*) filter (where e='fete_partage' and d like '%|statut'),
        'partages_facebook', count(*) filter (where e='fete_partage' and d like '%|facebook'),
        'invitations_whatsapp', count(*) filter (where e='fete_invite'))
      from public.events where e like 'fete\_%' and t > now() - make_interval(days => p_jours)),
    'par_fete', (select coalesce(jsonb_agg(x order by x->>'nom'), '[]'::jsonb) from (
        select jsonb_build_object('nom', split_part(d,'|',1),
          'personnes', count(distinct device) filter (where e='fete_ouvre'),
          'affiches', count(*) filter (where e='fete_affiche'),
          'partages', count(*) filter (where e='fete_partage')) x
        from public.events where e like 'fete\_%' and t > now() - make_interval(days => p_jours)
        group by split_part(d,'|',1)) s),
    'par_jour', (select coalesce(jsonb_agg(x order by x->>'jour'), '[]'::jsonb) from (
        select jsonb_build_object('jour', date(t),
          'personnes', count(distinct device) filter (where e='fete_ouvre'),
          'partages', count(*) filter (where e='fete_partage')) x
        from public.events where e like 'fete\_%' and t > now() - make_interval(days => p_jours)
        group by date(t)) s)
  ) into r;
  return r;
end $$;
revoke all on function public.admin_fete_stats(int) from public, anon;
grant execute on function public.admin_fete_stats(int) to authenticated;
