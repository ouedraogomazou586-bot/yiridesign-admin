-- Limites réglables pour la voix off standard, les sous-titres, le Portrait studio et le détourage
do $$ declare c text; begin
  for c in select conname from pg_constraint where conrelid = 'public.gratuit_limites'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%kind%' loop
    execute format('alter table public.gratuit_limites drop constraint %I', c);
  end loop;
end $$;
alter table public.gratuit_limites add constraint gratuit_limites_kind_check check (kind in ('cf','scan','ocr','bg','corr','pdf','voix_cf','soustitres','studio','detour'));
create or replace function public.admin_gratuit_set(p_limites jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k text; v integer;
begin
  if not public.is_admin() then raise exception 'acces refuse'; end if;
  for k in select jsonb_object_keys(p_limites) loop
    if k not in ('cf','scan','ocr','bg','corr','pdf','voix_cf','soustitres','studio','detour') then continue; end if;
    v := (p_limites ->> k)::integer;
    if v is null or v < 1 or v > 200 then raise exception 'limite invalide pour %', k; end if;
    insert into public.gratuit_limites(kind, max, maj) values (k, v, now())
      on conflict (kind) do update set max = excluded.max, maj = now();
  end loop;
  return (select coalesce(jsonb_object_agg(kind, max), '{}'::jsonb) from public.gratuit_limites);
end $$;
