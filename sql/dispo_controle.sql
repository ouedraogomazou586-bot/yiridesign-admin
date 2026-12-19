-- ===== Vérification de disponibilité avant les services : interrupteur dans l'application administrateur =====
insert into public.ia_reglages(cle, valeur) values ('dispo_controle', 'oui') on conflict (cle) do nothing;
create or replace function public.admin_dispo_get() returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return coalesce((select valeur from public.ia_reglages where cle = 'dispo_controle'), 'oui');
end $$;
create or replace function public.admin_dispo_set(p_valeur text) returns text
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  if p_valeur not in ('oui', 'non') then raise exception 'valeur invalide'; end if;
  insert into public.ia_reglages(cle, valeur, maj) values ('dispo_controle', p_valeur, now())
    on conflict (cle) do update set valeur = excluded.valeur, maj = now();
  return p_valeur;
end $$;
revoke all on function public.admin_dispo_get() from public, anon;
revoke all on function public.admin_dispo_set(text) from public, anon;
grant execute on function public.admin_dispo_get() to authenticated;
grant execute on function public.admin_dispo_set(text) to authenticated;
