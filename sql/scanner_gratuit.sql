-- ===== Scanner HD gratuit (version Play) : limite par jour et par appareil =====
-- À exécuter UNE SEULE FOIS dans Supabase : SQL Editor > New query > coller > Run.
create table if not exists public.ia_gratuit (
  device text not null,
  kind   text not null,
  jour   date not null default current_date,
  n      int  not null default 0,
  primary key (device, kind, jour)
);
alter table public.ia_gratuit enable row level security;   -- aucune règle : seul le serveur (clé service) y accède

-- p_prendre = false : regarde seulement combien il en reste. true : en consomme un (refusé si la limite est atteinte).
create or replace function public.ia_gratuit(p_device text, p_kind text, p_max int, p_prendre boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v int;
begin
  delete from public.ia_gratuit where jour < current_date - 7;
  if p_prendre then
    insert into public.ia_gratuit (device, kind, jour, n) values (p_device, p_kind, current_date, 0)
      on conflict (device, kind, jour) do nothing;
    update public.ia_gratuit set n = n + 1
     where device = p_device and kind = p_kind and jour = current_date and n < p_max
    returning n into v;
    if v is null then return jsonb_build_object('ok', false, 'reste', 0); end if;
    return jsonb_build_object('ok', true, 'reste', p_max - v);
  end if;
  select n into v from public.ia_gratuit where device = p_device and kind = p_kind and jour = current_date;
  return jsonb_build_object('ok', coalesce(v, 0) < p_max, 'reste', greatest(p_max - coalesce(v, 0), 0));
end $$;
revoke all on function public.ia_gratuit(text, text, int, boolean) from public, anon, authenticated;
