-- Admin only: change a material's code everywhere it is used, so the stock, history and
-- reports stay connected (ledger, POs, RS/POs, design mixes, costs, requests, closed months).

-- Replaces a material code in JSON: values of materialCode / outputMaterial at any depth.
create or replace function app_private.rename_code_json(j jsonb, p_old text, p_new text) returns jsonb
language plpgsql immutable as $$
declare
  k text;
  v jsonb;
  v_out jsonb;
begin
  if j is null then return null; end if;
  if jsonb_typeof(j) = 'object' then
    v_out := '{}'::jsonb;
    for k, v in select * from jsonb_each(j) loop
      if k in ('materialCode', 'outputMaterial') and v = to_jsonb(p_old) then
        v_out := v_out || jsonb_build_object(k, p_new);
      else
        v_out := v_out || jsonb_build_object(k, app_private.rename_code_json(v, p_old, p_new));
      end if;
    end loop;
    return v_out;
  elsif jsonb_typeof(j) = 'array' then
    select coalesce(jsonb_agg(app_private.rename_code_json(e, p_old, p_new) order by i), '[]'::jsonb)
      into v_out from jsonb_array_elements(j) with ordinality t(e, i);
    return v_out;
  end if;
  return j;
end $$;

-- Renames a key of a JSON object keyed by material code (closing balances, customer prices).
create or replace function app_private.rename_code_key(j jsonb, p_old text, p_new text) returns jsonb
language sql immutable as $$
  select case when j is not null and jsonb_typeof(j) = 'object' and j ? p_old
              then (j - p_old) || jsonb_build_object(p_new, j -> p_old) else j end
$$;

-- Old codes and what they became, so entries typed offline before a rename still save
-- (public.record_entry translates them while the old code isn't used again).
create table app_private.material_code_aliases (
  old_code text primary key,
  new_code text not null,
  renamed_at timestamptz not null default now()
);

-- An entry's JSON with renamed codes replaced by the current ones.
create or replace function app_private.current_codes(j jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare a app_private.material_code_aliases;
begin
  for a in select * from app_private.material_code_aliases order by renamed_at loop
    if strpos(j::text, to_json(a.old_code)::text) > 0
       and not exists (select 1 from public.materials where code = a.old_code) then
      j := app_private.rename_code_json(j, a.old_code, a.new_code);
    end if;
  end loop;
  return j;
end $$;

create or replace function public.rename_material_code(p_old text, p_new text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin']);
  v_old text := upper(trim(coalesce(p_old, '')));
  v_new text := upper(trim(coalesce(p_new, '')));
  v_before public.materials;
  v_entries int;
  v_like text;
begin
  -- No other writes may slip in with the old code while the references are rewritten.
  lock table public.ledger, public.adjustment_requests, public.design_mixes, public.purchase_orders,
    public.requisitions, public.sales_orders, public.invoices, public.periods, public.customers
    in share row exclusive mode;
  select * into v_before from public.materials where code = v_old for update;
  if not found then perform app_private.fail('Material ' || v_old || ' doesn''t exist.'); end if;
  if v_new !~ '^[A-Z0-9][A-Z0-9._-]{0,29}$' then
    perform app_private.fail('New code: letters, digits, dot, dash or underscore (up to 30), starting with a letter or digit.');
  end if;
  if v_new = v_old then perform app_private.fail('The new code is the same as the old one.'); end if;
  if exists (select 1 from public.materials where code = v_new) then
    perform app_private.fail('Code ' || v_new || ' is already used by another material.');
  end if;

  -- LIKE pattern of the quoted code ("_" is a wildcard in LIKE).
  v_like := '%' || replace(to_json(v_old)::text, '_', '\_') || '%';

  -- The new row first (the foreign keys need it), then every reference, then the old row.
  insert into public.materials
  select (jsonb_populate_record(null::public.materials,
            to_jsonb(v_before) || jsonb_build_object('code', v_new, 'updated_at', now(), 'updated_by', v_actor.id))).*;
  insert into public.material_costs
  select (jsonb_populate_record(null::public.material_costs,
            to_jsonb(c) || jsonb_build_object('code', v_new, 'updated_at', now(), 'updated_by', v_actor.id))).*
    from public.material_costs c where c.code = v_old;
  delete from public.material_costs where code = v_old;

  update public.ledger set material_code = v_new where material_code = v_old;
  update public.ledger set entry = app_private.rename_code_json(entry, v_old, v_new)
   where entry::text like v_like;
  get diagnostics v_entries = row_count;
  update public.adjustment_requests
     set material_code = case when material_code = v_old then v_new else material_code end,
         lines = app_private.rename_code_json(lines, v_old, v_new),
         payload = app_private.rename_code_json(payload, v_old, v_new)
   where material_code = v_old or lines::text like v_like
      or payload::text like v_like;
  update public.design_mixes
     set output_material = case when output_material = v_old then v_new else output_material end,
         components = app_private.rename_code_json(components, v_old, v_new)
   where output_material = v_old or components::text like v_like;
  update public.purchase_orders set lines = app_private.rename_code_json(lines, v_old, v_new)
   where lines::text like v_like;
  update public.requisitions set lines = app_private.rename_code_json(lines, v_old, v_new)
   where lines::text like v_like;
  update public.sales_orders set lines = app_private.rename_code_json(lines, v_old, v_new)
   where lines::text like v_like;
  update public.invoices set lines = app_private.rename_code_json(lines, v_old, v_new)
   where lines::text like v_like;
  update public.periods set balances = app_private.rename_code_key(balances, v_old, v_new) where balances ? v_old;
  update public.customers set prices = app_private.rename_code_key(prices, v_old, v_new) where prices ? v_old;

  delete from public.materials where code = v_old;

  update app_private.material_code_aliases set new_code = v_new where new_code = v_old;
  insert into app_private.material_code_aliases (old_code, new_code) values (v_old, v_new)
  on conflict (old_code) do update set new_code = excluded.new_code, renamed_at = now();

  perform app_private.audit(v_actor, 'material.renameCode', 'material', v_new,
    'Changed material code ' || v_old || ' → ' || v_new || ' (' || v_entries || ' ledger entries)',
    to_jsonb(v_before), (select to_jsonb(m) from public.materials m where code = v_new));
end $$;

revoke execute on all functions in schema app_private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
