-- YiriDesign : paiements de TEST exclus des chiffres (chiffre d'affaires, réussis, échoués...)
-- À exécuter UNE SEULE FOIS dans Supabase > SQL Editor, APRÈS finance.sql et paiements.sql. Aucune donnée n'est supprimée.
-- Un paiement marqué « test » reste dans la base, mais n'est plus compté dans l'onglet Finances.

alter table public.ia_paiements add column if not exists test boolean not null default false;

create or replace function public.admin_finance(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare d0 timestamptz; d1 timestamptz; r jsonb;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  d0 := coalesce(p_debut, current_date - 29)::timestamptz; d1 := (coalesce(p_fin, current_date) + 1)::timestamptz;
  with v as (   -- toutes les ventes de la période : codes payés + paiements Mobile Money
    select created as at, montant, credits, coalesce(nullif(pack,''),'Sans pack') as pack, 'Code (WhatsApp)' as canal, used_by as device, code as ref, (used_at is not null) as active
      from ia_codes where not offert and montant > 0 and created >= d0 and created < d1
    union all
    select at, montant, credits, coalesce(nullif(pack,''),'Sans pack'), coalesce(nullif(operateur,''),'Mobile Money'), device, ref, true
      from ia_paiements where statut = 'ok' and not test and at >= d0 and at < d1
  ), cons as (
    select kind, sum(cost) as cr, count(*) as n from ia_log where at >= d0 and at < d1 and not refunded group by 1
  )
  select jsonb_build_object(
    'debut', d0::date, 'fin', (d1 - interval '1 day')::date,
    'ca', coalesce((select sum(montant) from v), 0),
    'nb', (select count(*) from v),
    'panier', coalesce((select round(avg(montant)) from v), 0),
    'credits_vendus', coalesce((select sum(credits) from v), 0),
    'clients', (select count(distinct device) from v where device is not null),
    'codes_actives', (select count(*) from v where canal = 'Code (WhatsApp)' and active),
    'codes_attente', (select count(*) from v where canal = 'Code (WhatsApp)' and not active),
    'codes_offerts', (select count(*) from ia_codes where offert and created >= d0 and created < d1),
    'credits_offerts', coalesce((select sum(credits) from ia_codes where offert and created >= d0 and created < d1), 0),
    'credits_consommes', coalesce((select sum(cr) from cons), 0),
    'credits_rendus', coalesce((select sum(cost) from ia_log where at >= d0 and at < d1 and refunded), 0),
    'par_jour', coalesce((select jsonb_agg(jsonb_build_object('jour', j, 'ca', ca, 'n', n) order by j) from (select at::date j, sum(montant) ca, count(*) n from v group by 1) x), '[]'::jsonb),
    'par_pack', coalesce((select jsonb_agg(jsonb_build_object('nom', pack, 'ca', ca, 'n', n) order by ca desc) from (select pack, sum(montant) ca, count(*) n from v group by 1) x), '[]'::jsonb),
    'par_canal', coalesce((select jsonb_agg(jsonb_build_object('nom', canal, 'ca', ca, 'n', n) order by ca desc) from (select canal, sum(montant) ca, count(*) n from v group by 1) x), '[]'::jsonb),
    'par_service', coalesce((select jsonb_agg(jsonb_build_object('nom', kind, 'credits', cr, 'n', n) order by cr desc) from cons), '[]'::jsonb),
    'liste', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'montant', montant, 'credits', credits, 'pack', pack, 'canal', canal, 'ref', ref, 'active', active) order by at desc) from (select * from v order by at desc limit 300) x), '[]'::jsonb),
    -- valeurs actuelles (indépendantes de la période)
    'solde_clients', coalesce((select sum(solde) from ia_wallet), 0),
    'abonnes_actifs', (select count(*) from ia_abo where jusqu > now()),
    'codes_dispo', (select count(*) from ia_codes where used_by is null),
    'valeur_codes_dispo', coalesce((select sum(montant) from ia_codes where used_by is null and not offert), 0)
  ) into r;
  return r;
end $$;

create or replace function public.admin_paiements(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare d0 timestamptz; d1 timestamptz; r jsonb;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  d0 := coalesce(p_debut, current_date - 29)::timestamptz; d1 := (coalesce(p_fin, current_date) + 1)::timestamptz;
  with p as (select * from ia_paiements where not test and at >= d0 and at < d1)
  select jsonb_build_object(
    'total', (select count(*) from p),
    'ok', (select count(*) from p where statut = 'ok'),
    'echec', (select count(*) from p where statut = 'echec'),
    'attente', (select count(*) from p where statut = 'attente'),
    'montant_ok', coalesce((select sum(montant) from p where statut = 'ok'), 0),
    'montant_perdu', coalesce((select sum(montant) from p where statut = 'echec'), 0),
    'par_operateur', coalesce((select jsonb_agg(jsonb_build_object('nom', o, 'ok', a, 'echec', b) order by a + b desc)
        from (select coalesce(nullif(operateur,''),'Mobile Money') o, count(*) filter (where statut='ok') a, count(*) filter (where statut='echec') b from p group by 1) x), '[]'::jsonb),
    'echecs', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'montant', montant, 'operateur', operateur, 'motif', motif, 'ref', ref) order by at desc)
        from (select * from p where statut in ('echec','attente') order by at desc limit 30) x), '[]'::jsonb)
  ) into r;
  return r;
end $$;

-- Liste de tous les paiements de la période (même ceux marqués test), pour pouvoir les marquer
create or replace function public.admin_paiements_liste(p_debut date, p_fin date) returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare d0 timestamptz; d1 timestamptz;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  d0 := coalesce(p_debut, current_date - 29)::timestamptz; d1 := (coalesce(p_fin, current_date) + 1)::timestamptz;
  return coalesce((select jsonb_agg(jsonb_build_object('at', at, 'montant', montant, 'operateur', operateur, 'statut', statut, 'ref', ref, 'test', test) order by at desc)
    from (select * from ia_paiements where at >= d0 and at < d1 order by at desc limit 200) x), '[]'::jsonb);
end $$;

-- Marque un paiement (ou tous ceux d'une période si p_ref est vide) comme test, ou le remet dans les chiffres
create or replace function public.admin_paiement_test(p_ref text, p_test boolean, p_debut date, p_fin date) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  if coalesce(p_ref,'') <> '' then
    update ia_paiements set test = coalesce(p_test,true) where ref = p_ref;
  else
    update ia_paiements set test = coalesce(p_test,true)
      where at >= coalesce(p_debut, current_date - 29)::timestamptz and at < (coalesce(p_fin, current_date) + 1)::timestamptz;
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.admin_finance(date, date), public.admin_paiements(date, date), public.admin_paiements_liste(date, date), public.admin_paiement_test(text, boolean, date, date) from public, anon;
grant execute on function public.admin_finance(date, date), public.admin_paiements(date, date), public.admin_paiements_liste(date, date), public.admin_paiement_test(text, boolean, date, date) to authenticated;
