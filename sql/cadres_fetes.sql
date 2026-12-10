-- ===== Cadres officiels des fêtes (une ligne par fête et par année) =====
-- À exécuter UNE SEULE FOIS dans Supabase : SQL Editor > New query > coller > Run.
create table if not exists public.cadres_fetes(
  id bigserial primary key,
  fete text not null,
  annee int not null,
  debut date not null,
  fin date not null,
  image text not null,
  cree timestamptz not null default now());
alter table public.cadres_fetes enable row level security;
-- aucune politique : la table n'est lue ou écrite que par les fonctions ci-dessous

-- lecture publique (application) : cadres actifs ou récents
create or replace function public.public_cadres()
returns jsonb language sql security definer set search_path = public stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'fete',fete,'annee',annee,'debut',debut,'fin',fin,'image',image) order by debut),'[]'::jsonb)
  from public.cadres_fetes where fin >= current_date - 1;
$$;

-- administrateur : liste complète
create or replace function public.admin_cadres_list()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',id,'fete',fete,'annee',annee,'debut',debut,'fin',fin,'image',image) order by debut),'[]'::jsonb)
          from public.cadres_fetes);
end $$;

-- administrateur : ajouter un cadre
create or replace function public.admin_cadre_add(p_fete text, p_annee int, p_debut date, p_fin date, p_image text)
returns bigint language plpgsql security definer set search_path = public as $$
declare r bigint;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  if p_fin < p_debut then raise exception 'date de fin avant le début'; end if;
  insert into public.cadres_fetes(fete,annee,debut,fin,image) values (p_fete,p_annee,p_debut,p_fin,p_image) returning id into r;
  return r;
end $$;

-- administrateur : supprimer un cadre
create or replace function public.admin_cadre_del(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  delete from public.cadres_fetes where id = p_id;
end $$;

revoke all on function public.public_cadres() from public;
grant execute on function public.public_cadres() to anon, authenticated;
revoke all on function public.admin_cadres_list() from public, anon;
grant execute on function public.admin_cadres_list() to authenticated;
revoke all on function public.admin_cadre_add(text,int,date,date,text) from public, anon;
grant execute on function public.admin_cadre_add(text,int,date,date,text) to authenticated;
revoke all on function public.admin_cadre_del(bigint) from public, anon;
grant execute on function public.admin_cadre_del(bigint) to authenticated;
