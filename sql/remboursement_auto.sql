-- ===== Remboursement automatique (YiriDesign) =====
-- À exécuter UNE SEULE FOIS dans Supabase : SQL Editor > New query > coller > Run.
-- Chaque appel payant réussi est noté avec un numéro aléatoire (rid) choisi par l'application.
-- Si le résultat n'arrive pas sur le téléphone (coupure réseau, image illisible), l'application demande
-- le remboursement : il n'est accordé qu'au même téléphone, une seule fois, dans les 30 minutes.

create table if not exists public.ia_rid (
  rid        text primary key,
  device     text not null,
  kind       text,
  log        text,
  rembourse  boolean not null default false,
  motif      text,
  cree       timestamptz not null default now(),
  rembourse_le timestamptz
);
alter table public.ia_rid enable row level security;   -- aucune règle : seul le serveur (clé service) y accède
create index if not exists ia_rid_cree on public.ia_rid (cree);

create or replace function public.ia_rid_note(p_rid text, p_device text, p_kind text, p_log text)
returns void language sql security definer set search_path = public as $$
  insert into public.ia_rid (rid, device, kind, log) values (p_rid, p_device, p_kind, p_log)
  on conflict (rid) do nothing;
  delete from public.ia_rid where cree < now() - interval '7 days';
$$;

create or replace function public.ia_rid_rembourser(p_rid text, p_device text, p_motif text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.ia_rid%rowtype;
begin
  update public.ia_rid
     set rembourse = true, motif = left(coalesce(p_motif, ''), 40), rembourse_le = now()
   where rid = p_rid and device = p_device and not rembourse and cree > now() - interval '30 minutes'
  returning * into r;
  if not found then return jsonb_build_object('ok', false); end if;
  execute format('select public.ia_refund(%L)', r.log);
  return jsonb_build_object('ok', true, 'kind', r.kind);
end $$;

-- Pour l'admin : remboursements automatiques des 30 derniers jours
create or replace function public.admin_rembourses(p_jours int default 30)
returns jsonb language sql security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'motif', motif, 'le', rembourse_le) order by rembourse_le desc), '[]'::jsonb)
    from (select * from public.ia_rid where rembourse and rembourse_le > now() - make_interval(days => p_jours) order by rembourse_le desc limit 50) t;
$$;

revoke all on function public.ia_rid_note(text, text, text, text) from public, anon, authenticated;
revoke all on function public.ia_rid_rembourser(text, text, text) from public, anon, authenticated;
revoke all on function public.admin_rembourses(int) from public, anon;
grant execute on function public.admin_rembourses(int) to authenticated;
