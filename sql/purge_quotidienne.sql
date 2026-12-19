-- Nettoyage quotidien (03h17 UTC) : tient la promesse de la politique de confidentialité (numéros de demande effacés après 7 jours)
-- et évite que les journaux grossissent sans fin.
create or replace function public.purge_quotidienne() returns void language sql security definer set search_path = public as $$
  delete from public.ia_rid where cree < now() - interval '7 days';
  delete from public.ia_try where at < now() - interval '2 days';
  delete from public.ia_fournisseurs_log where t < now() - interval '90 days';
$$;
revoke all on function public.purge_quotidienne() from public, anon, authenticated;
select cron.schedule('purge_quotidienne', '17 3 * * *', 'select public.purge_quotidienne()');
