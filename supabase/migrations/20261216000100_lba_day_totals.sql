-- The LBA# form (F-PR-3.4) is encoded at the end of the day: one total per material, in loader
-- buckets or Mobile Automation tonnes, without hourly counts. Its entries still get one
-- automatic LBA# per form (shared through formGroup).
--
-- Also re-applies, safely, the parts of 20261213000100_operations_v3.sql and
-- 20261214000100_rename_material_code.sql that were changed after they were first written
-- (old material codes, table locks, keeping project / RS# reference on edits), in case a
-- database already had the earlier version of those files.

create or replace function public.record_entry(p_id uuid, p_entry jsonb, p_client_created_at timestamptz)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
  v_type text;
  v_mat public.materials;
  v_req public.requisitions;
  v_line jsonb;
  v_qty numeric;
  v_form text;
  v_typed text;
begin
  if exists (select 1 from public.ledger where id = p_id) then return 'exists'; end if;
  if p_entry is null or jsonb_typeof(p_entry) <> 'object' then perform app_private.fail('The entry is missing.'); end if;
  p_entry := app_private.current_codes(p_entry);
  v_type := p_entry ->> 'type';

  -- A delivery is measured by LxWxH or by the weighbridge (since v3).
  if v_type = 'delivery' and not p_entry ? 'volumeMethod' then
    perform app_private.fail('Choose how the volume was measured: LxWxH or weighbridge.');
  end if;

  -- Automatic LBB# / LBA#: every entry of one form (same formGroup) shares the number. The
  -- LBA# form now carries the day's totals only (no hourly counts), so its formGroup marks it.
  if v_type in ('feed', 'production') then
    v_typed := trim(coalesce(p_entry ->> 'formNumber', ''));
    if v_typed = '' and (p_entry ? 'hours' or coalesce(p_entry ->> 'formGroup', '') <> '') then
      if coalesce(p_entry ->> 'formGroup', '') <> '' then
        perform pg_advisory_xact_lock(hashtext('formGroup:' || (p_entry ->> 'formGroup')));
        select l.entry ->> 'formNumber' into v_form from public.ledger l
         where l.entry ? 'formGroup' and l.entry ->> 'formGroup' = p_entry ->> 'formGroup' and l.type = v_type
         limit 1;
      end if;
      v_form := coalesce(v_form, app_private.next_series(case when v_type = 'feed' then 'LBB' else 'LBA' end));
      p_entry := jsonb_set(p_entry, '{formNumber}', to_jsonb(v_form));
    elsif upper(v_typed) ~ '^(LBB|LBA)-[0-9]{6}$' then
      -- Wait for a number being handed out right now, so the "already encoded" check sees it.
      perform 1 from app_private.series_counters where kind = upper(left(v_typed, 3)) for update;
    end if;
  end if;

  if v_type in ('delivery', 'issuance') and p_entry ? 'volumeMethod' then
    if v_type = 'delivery' then
      select * into v_mat from public.materials where code = p_entry ->> 'materialCode';
      if not found then perform app_private.fail('Material doesn''t exist.'); end if;
    else
      select * into v_req from public.requisitions where id = (p_entry ->> 'requisitionId')::uuid;
      if not found then perform app_private.fail('That RS/PO doesn''t exist.'); end if;
      v_line := v_req.lines -> app_private.num(p_entry, 'lineIndex', 'Line')::integer;
      if v_line is null then perform app_private.fail('That line isn''t on the RS/PO.'); end if;
      select * into v_mat from public.materials where code = v_line ->> 'materialCode';
    end if;
    v_qty := app_private.measured_volume(p_entry, v_mat);
    perform app_private.require_qty(p_entry, v_qty, 'Quantity (cu.m)');
    if v_type = 'issuance' then
      -- Tonnes for the earlier checks: the net weight (weighbridge); LxWxH needs no tonnes.
      p_entry := p_entry - array['method', 'tons', 'buckets', 'bucketCapacity'];
      if p_entry ->> 'volumeMethod' = 'weighbridge' then
        p_entry := p_entry || jsonb_build_object('method', 'tonnes', 'tons', (p_entry ->> 'netWeight')::numeric);
      end if;
    end if;
  end if;

  if v_type = 'issuance' then
    v_typed := trim(coalesce(p_entry ->> 'slipNumber', ''));
    if v_typed = '' then
      p_entry := jsonb_set(p_entry, '{slipNumber}', to_jsonb(app_private.next_series('WS')));
    elsif upper(v_typed) ~ '^WS-[0-9]{6}$' then
      perform 1 from app_private.series_counters where kind = 'WS' for update;
    end if;
  end if;

  return app_private.record_entry_checked(p_id, p_entry, p_client_created_at);
end $$;


-- ---------- material code changes ----------

-- Old codes and what they became, so entries typed offline before a rename still save
-- (public.record_entry translates them while the old code isn't used again).
create table if not exists app_private.material_code_aliases (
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
    public.requisitions, public.sales_orders, public.invoices, public.periods, public.customers,
    public.material_costs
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

-- ---------- edits keep the project / RS# reference when the field is left out ----------

-- An approved PO edit also updates the RS# reference (the rest is app_private.update_purchase_order).
create or replace function app_private.update_purchase_order(v_actor public.profiles, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_before public.purchase_orders;
  v_row public.purchase_orders;
  v_number text := app_private.doc_number(p ->> 'poNumber', 'PO#');
  v_lines jsonb;
  v_missing text;
begin
  if not exists (select 1 from public.suppliers where code = p ->> 'supplierCode') then
    perform app_private.fail('Supplier doesn''t exist.');
  end if;
  v_lines := app_private.check_lines(p -> 'lines', array['raw'], 'a purchase order', false);
  perform app_private.text_field(p, 'rsReference', 'RS# reference', 40, false);
  select * into v_before from public.purchase_orders where id = (p ->> 'id')::uuid for update;
  if not found then perform app_private.fail('PO not found.'); end if;
  if v_before.status = 'cancelled' then perform app_private.fail('A cancelled PO can''t be changed.'); end if;
  select string_agg(distinct l.material_code, ', ') into v_missing from public.ledger l
   where l.po_id = v_before.id and l.type = 'delivery'
     and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)
     and not exists (select 1 from jsonb_array_elements(v_lines) x where x ->> 'materialCode' = l.material_code);
  if v_missing is not null then perform app_private.fail('Deliveries of ' || v_missing || ' are already on this PO.'); end if;
  if v_before.supplier_code <> p ->> 'supplierCode' and exists (
       select 1 from public.ledger l where l.po_id = v_before.id
          and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)) then
    perform app_private.fail('The supplier can''t change once deliveries are recorded.');
  end if;
  if v_number <> v_before.po_number and exists (select 1 from public.purchase_orders where po_number = v_number) then
    perform app_private.fail('PO# ' || v_number || ' already exists.');
  end if;
  update public.purchase_orders
     set po_number = v_number, supplier_code = p ->> 'supplierCode', date = app_private.parse_date(p ->> 'date', 'PO date'),
         lines = v_lines, notes = left(coalesce(p ->> 'notes', ''), 300), rs_reference = case when p ? 'rsReference' then coalesce(p ->> 'rsReference', '')
                                                                                else v_before.rs_reference end,
         updated_at = now(), updated_by = v_actor.id
   where id = v_before.id
  returning * into v_row;
  perform app_private.audit(v_actor, 'purchaseOrder.update', 'purchaseOrder', v_row.id::text,
    'Updated PO# ' || v_number, to_jsonb(v_before), to_jsonb(v_row));
  return v_row.id;
end $$;

create or replace function app_private.update_requisition(v_actor public.profiles, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform app_private.text_field(p, 'project', 'Address / project', 150, false);
  v_id := app_private.update_requisition_base(v_actor, p);
  -- A request sent without the field (an older app) keeps the project already saved.
  if p ? 'project' then
    update public.requisitions set project = trim(coalesce(p ->> 'project', '')) where id = v_id;
  end if;
  return v_id;
end $$;

revoke execute on all functions in schema app_private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
