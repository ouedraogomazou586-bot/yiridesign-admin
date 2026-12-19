-- Durcissement paiement : plafond global de demandes en attente (contre la création en masse de pages de paiement avec de faux identifiants)
-- + nettoyage des demandes jamais payées après 30 jours.
create or replace function public.ap_creer(p_device text, p_kind text, p_idx integer, p_operateur text)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare o jsonb; x jsonb; m int; cr int := 0; jr int := 0; nom text; nid bigint;
begin
  if p_device is null or p_device !~ '^[A-Za-z0-9_-]{6,64}$' then raise exception 'appareil invalide'; end if;
  if p_kind not in ('pack','abo') then raise exception 'offre inconnue'; end if;
  if (select count(*) from ia_paiements where device = p_device and statut = 'attente' and at > now() - interval '1 hour') >= 5 then
    raise exception 'trop de demandes, reessaie plus tard'; end if;
  if (select count(*) from ia_paiements where statut = 'attente' and at > now() - interval '1 hour') >= 300 then
    raise exception 'service tres sollicite, reessaie plus tard'; end if;
  select value->'offres' into o from config where key = 'ia';
  if o is null then raise exception 'offres absentes'; end if;
  if p_kind = 'pack' then
    x := o->'packs'->p_idx;
    if x is null then raise exception 'offre inconnue'; end if;
    cr := coalesce((x->>'credits')::int, 0); nom := coalesce(nullif(x->>'nom',''), 'Pack ' || cr);
  else
    x := o->'abo';
    if x is null then raise exception 'offre inconnue'; end if;
    jr := coalesce((x->>'jours')::int, 30); nom := 'Abonnement ' || jr || ' j';
  end if;
  m := coalesce(nullif(x->>'montant','')::int, nullif(regexp_replace(coalesce(x->>'prix',''), '[^0-9]', '', 'g'), '')::int);
  if m is null or m < 100 or m > 500000 or (cr = 0 and jr = 0) then raise exception 'prix invalide'; end if;
  insert into ia_paiements(device, montant, credits, jours, pack, canal, operateur, ref, statut)
    values (p_device, m, cr, jr, nom, 'mobile_money', p_operateur, 'tmp-' || gen_random_uuid(), 'attente') returning ia_paiements.id into nid;
  return jsonb_build_object('id', nid, 'montant', m, 'credits', cr, 'jours', jr, 'nom', nom);
end $function$;
