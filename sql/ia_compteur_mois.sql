-- Compteur mensuel (caractères de voix off envoyés à Google / Azure) : réserve p_ajout seulement si le total reste sous p_max.
-- Remis à zéro automatiquement chaque mois (une ligne par mois). Appelé par le serveur uniquement.
create table if not exists public.ia_compteur_mois (
  cle text not null,
  mois text not null,
  n bigint not null default 0,
  primary key (cle, mois)
);
alter table public.ia_compteur_mois enable row level security;
create or replace function public.ia_compteur_mois(p_cle text, p_ajout int, p_max bigint)
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare m text := to_char(now() at time zone 'utc', 'YYYY-MM'); v bigint;
begin
  insert into public.ia_compteur_mois (cle, mois, n) values (p_cle, m, 0) on conflict do nothing;
  update public.ia_compteur_mois set n = n + greatest(p_ajout, 0)
   where cle = p_cle and mois = m and n + greatest(p_ajout, 0) <= p_max
   returning n into v;
  if v is null then
    select n into v from public.ia_compteur_mois where cle = p_cle and mois = m;
    return jsonb_build_object('ok', false, 'n', v);
  end if;
  return jsonb_build_object('ok', true, 'n', v);
end $$;
revoke all on function public.ia_compteur_mois(text,int,bigint) from public, anon, authenticated;
grant execute on function public.ia_compteur_mois(text,int,bigint) to service_role;
