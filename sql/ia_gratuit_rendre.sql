-- Rend un essai gratuit quand le service a échoué (appelé par le serveur uniquement).
create or replace function public.ia_gratuit_rendre(p_device text, p_kind text)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update public.ia_gratuit set n = greatest(n - 1, 0)
   where device = p_device and kind = p_kind and jour = current_date;
end $$;
revoke all on function public.ia_gratuit_rendre(text,text) from public, anon, authenticated;
grant execute on function public.ia_gratuit_rendre(text,text) to service_role;
