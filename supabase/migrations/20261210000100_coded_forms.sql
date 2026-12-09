-- Coded forms (docs: F-PR-3.3, F-PR-3.4, F-IM-2.1b).
--   * Loader Bucket Form - Boulders (LBB#) and - Aggregates (LBA#): the form number and the buckets
--     per hour are kept on the feed / production entries; the total must match the hourly counts,
--     and a form number is encoded only once (per material for LBA#).
--   * Withdrawal Slip (WS No.): always against an RS/PO; weighed in tonnes and converted to cu.m
--     with the material's unit weight; a WS No. is encoded only once.
--   * Boulders can be requested on an RS/PO (they are on the withdrawal slip).

create or replace function app_private.form_number(value text, label text) returns text
language plpgsql immutable as $$
declare v text := upper(regexp_replace(trim(coalesce(value, '')), '\s+', ' ', 'g'));
begin
  if v = '' then perform app_private.fail(label || ' is required.'); end if;
  if char_length(v) > 30 then perform app_private.fail(label || ': at most 30 characters.'); end if;
  return v;
end $$;

-- Hour rows of a loader bucket form: [{slot: '07', buckets: 12, note: ''}]; returns the total buckets.
create or replace function app_private.check_hours(p_hours jsonb) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  h jsonb;
  v_total numeric := 0;
  v_slots text[] := '{}';
begin
  if jsonb_typeof(p_hours) is distinct from 'array' or jsonb_array_length(p_hours) > 24 then
    perform app_private.fail('A loader bucket form has at most 24 hours.');
  end if;
  for h in select * from jsonb_array_elements(p_hours) loop
    if coalesce(h ->> 'slot', '') !~ '^([01][0-9]|2[0-3])$' then perform app_private.fail('Unknown hour on the form.'); end if;
    if (h ->> 'slot') = any (v_slots) then perform app_private.fail('Each hour can appear only once.'); end if;
    v_slots := v_slots || (h ->> 'slot');
    if jsonb_typeof(h -> 'buckets') is distinct from 'number' or (h ->> 'buckets')::numeric < 0
       or (h ->> 'buckets')::numeric > 1000 then
      perform app_private.fail('Buckets per hour must be a number from 0 to 1000.');
    end if;
    perform app_private.text_field(h, 'note', 'Hour remarks', 200, false);
    v_total := v_total + (h ->> 'buckets')::numeric;
  end loop;
  return v_total;
end $$;

create or replace function public.record_entry(p_id uuid, p_entry jsonb, p_client_created_at timestamptz)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
  v_type text := p_entry ->> 'type';
  v_date date;
  v_material text;
  v_qdr text;
  v_customer text;
  v_order uuid;
  v_hauler text;
  v_body numeric;
  v_mix public.design_mixes;
  v_mat public.materials;
  v_qty numeric;
  v_comp jsonb;
  v_sum numeric;
  v_po public.purchase_orders;
  v_req public.requisitions;
  v_line jsonb;
  v_index integer;
  v_issued numeric;
  v_form text;
begin
  if exists (select 1 from public.ledger where id = p_id) then return 'exists'; end if;
  if v_type is null or v_type not in ('delivery', 'hauling', 'feed', 'production', 'waste', 'blending', 'issuance') then
    perform app_private.fail('Unknown entry type.');
  end if;
  v_date := app_private.parse_date(p_entry ->> 'date', 'Date');
  if v_date > public.manila_today() + 1 then perform app_private.fail('The date can''t be in the future.'); end if;
  perform app_private.require_period_open(v_date);
  perform app_private.text_field(p_entry, 'remarks', 'Remarks', 200, false);

  case v_type
    when 'delivery' then
      -- Every delivery is received against a purchase order of the same supplier.
      select * into v_po from public.purchase_orders where po_number = upper(trim(coalesce(p_entry ->> 'poNumber', '')));
      if not found then perform app_private.fail('PO# ' || coalesce(p_entry ->> 'poNumber', '?') || ' doesn''t exist.'); end if;
      if v_po.status <> 'open' then
        perform app_private.fail('PO# ' || v_po.po_number || ' is ' || v_po.status || '.');
      end if;
      if v_po.supplier_code is distinct from p_entry ->> 'supplierCode' then
        perform app_private.fail('The supplier doesn''t match PO# ' || v_po.po_number || '.');
      end if;
      v_qdr := app_private.text_field(p_entry, 'qdrNumber', 'Q.DR#', 30, true);
      perform app_private.text_field(p_entry, 'plateNumber', 'Plate number', 20, true);
      v_material := p_entry ->> 'materialCode';
      perform app_private.material_of_type(v_material, array['raw'], 'deliveries');
      if not exists (select 1 from jsonb_array_elements(v_po.lines) l where l ->> 'materialCode' = v_material) then
        perform app_private.fail(v_material || ' isn''t on PO# ' || v_po.po_number || '.');
      end if;
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 100000);
    when 'hauling' then
      v_customer := p_entry ->> 'customerCode';
      if not exists (select 1 from public.customers where code = v_customer) then
        perform app_private.fail('Customer doesn''t exist.');
      end if;
      perform app_private.text_field(p_entry, 'customerPo', 'Customer P.O. #', 40, false);
      v_qdr := app_private.text_field(p_entry, 'qdrNumber', 'Q.DR#', 30, true);
      select hauler_code, body_volume into v_hauler, v_body from public.trucks where id = p_entry ->> 'truckId';
      if v_hauler is null then perform app_private.fail('Truck doesn''t exist.'); end if;
      if v_hauler <> p_entry ->> 'haulerCode' then perform app_private.fail('The hauler doesn''t match the truck.'); end if;
      perform app_private.text_field(p_entry, 'plateNumber', 'Plate number', 20, true);
      v_material := p_entry ->> 'materialCode';
      perform app_private.material_of_type(v_material, array['product', 'byproduct', 'blended'], 'hauling');
      select * into v_mat from public.materials where code = v_material;
      -- The factors must be the master-data values, and the quantity what they give.
      if app_private.positive(p_entry, 'truckVolume', 'Truck volume') <> v_body then
        perform app_private.fail('The truck''s body volume has changed since this entry was typed. Discard it and enter it again.');
      end if;
      if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> v_mat.unit_weight then
        perform app_private.fail('The unit weight of ' || v_material || ' has changed since this entry was typed. Discard it and enter it again.');
      end if;
      if jsonb_typeof(p_entry -> 'weighbridgeTons') = 'number' then
        if p_entry ->> 'basis' <> 'weighbridge' then perform app_private.fail('Unknown hauling basis.'); end if;
        v_qty := round(app_private.amount(p_entry, 'weighbridgeTons', 'Weighbridge weight', 1000) / v_mat.unit_weight, 3);
      elsif coalesce(jsonb_typeof(p_entry -> 'weighbridgeTons'), 'null') = 'null' then
        if p_entry ->> 'basis' is distinct from 'truck-volume' then perform app_private.fail('Unknown hauling basis.'); end if;
        v_qty := v_body;
      else
        perform app_private.fail('Weighbridge weight must be a number.');
      end if;
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 1000);
      perform app_private.require_qty(p_entry, v_qty, 'Quantity (cu.m)');
      if abs(app_private.num(p_entry, 'variance', 'Variance')
             - case when p_entry ->> 'basis' = 'weighbridge' then round(v_qty - v_body, 3) else 0 end) > 0.0011 then
        perform app_private.fail('Variance doesn''t match the entry''s factors.');
      end if;
      if coalesce(p_entry ->> 'salesOrderId', '') <> '' then
        v_order := (p_entry ->> 'salesOrderId')::uuid;
        if not exists (select 1 from public.sales_orders where id = v_order and customer_code = v_customer) then
          perform app_private.fail('That sales order belongs to another customer.');
        end if;
      end if;
    when 'feed', 'production' then
      -- Hauling to the crusher (feed) may be recorded without an operator.
      if (v_type = 'production' or coalesce(p_entry ->> 'operatorCode', '') <> '')
         and not exists (select 1 from public.operators where code = p_entry ->> 'operatorCode') then
        perform app_private.fail('Operator doesn''t exist.');
      end if;
      perform app_private.text_field(p_entry, 'equipment', 'Loader / equipment no.', 30, false);
      v_material := p_entry ->> 'materialCode';
      perform app_private.material_of_type(v_material,
        case when v_type = 'feed' then array['raw'] else array['product', 'byproduct'] end,
        case when v_type = 'feed' then 'crusher feed' else 'production' end);
      select * into v_mat from public.materials where code = v_material;
      if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> v_mat.unit_weight then
        perform app_private.fail('The unit weight of ' || v_material
          || ' has changed since this entry was typed. Discard it and enter it again.');
      end if;
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 100000);
      if v_type = 'production' and p_entry ->> 'method' = 'tonnes' then
        -- Mobile Automation: tonnes from its own system, converted with the unit weight.
        perform app_private.require_qty(p_entry,
          app_private.amount(p_entry, 'tons', 'Tonnes', 100000) / v_mat.unit_weight, 'Quantity (cu.m)');
      elsif coalesce(p_entry ->> 'method', 'buckets') = 'buckets' then
        if app_private.positive(p_entry, 'bucketCapacity', 'Bucket capacity') <> v_mat.bucket_capacity then
          perform app_private.fail('The bucket capacity of ' || v_material
            || ' has changed since this entry was typed. Discard it and enter it again.');
        end if;
        perform app_private.require_qty(p_entry,
          app_private.amount(p_entry, 'buckets', 'Number of buckets', 10000) * v_mat.bucket_capacity, 'Quantity (cu.m)');
      else
        perform app_private.fail('Unknown measuring method.');
      end if;
      -- Coded loader bucket forms: LBB# (F-PR-3.3, boulders) / LBA# (F-PR-3.4, aggregates) with hourly counts.
      if p_entry ? 'formNumber' then
        v_form := app_private.form_number(p_entry ->> 'formNumber', case when v_type = 'feed' then 'LBB#' else 'LBA#' end);
        p_entry := jsonb_set(p_entry, '{formNumber}', to_jsonb(v_form));
        if exists (select 1 from public.ledger l
                    where l.type = v_type and l.entry ->> 'formNumber' = v_form
                      and (v_type = 'feed' or l.material_code = v_material)
                      and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)) then
          perform app_private.fail(case when v_type = 'feed' then 'LBB# ' || v_form
            else v_material || ' on LBA# ' || v_form end || ' is already encoded.');
        end if;
      end if;
      if p_entry ? 'hours' then
        if coalesce(p_entry ->> 'method', 'buckets') <> 'buckets' then
          perform app_private.fail('Hourly counts are only for loader bucket forms.');
        end if;
        if abs(app_private.check_hours(p_entry -> 'hours') - (p_entry ->> 'buckets')::numeric) > 0.0011 then
          perform app_private.fail('The number of buckets doesn''t match the hourly counts.');
        end if;
      end if;
    when 'waste' then
      if coalesce(p_entry ->> 'operatorCode', '') <> ''
         and not exists (select 1 from public.operators where code = p_entry ->> 'operatorCode') then
        perform app_private.fail('Operator doesn''t exist.');
      end if;
      v_material := p_entry ->> 'materialCode';
      perform app_private.material_of_type(v_material, array['byproduct'], 'a waste estimate');
      perform app_private.amount(p_entry, 'quantity', 'Estimated quantity (cu.m)', 100000);
      if coalesce((p_entry ->> 'estimated')::boolean, false) is not true then
        perform app_private.fail('Waste entries must be marked as estimates.');
      end if;
    when 'blending' then
      if not exists (select 1 from public.operators where code = p_entry ->> 'operatorCode') then
        perform app_private.fail('Operator doesn''t exist.');
      end if;
      perform app_private.text_field(p_entry, 'equipment', 'Loader / equipment no.', 30, false);
      select * into v_mix from public.design_mixes where code = p_entry ->> 'mixCode';
      if not found then perform app_private.fail('Design mix doesn''t exist.'); end if;
      if v_mix.output_material <> p_entry ->> 'outputMaterial' then
        perform app_private.fail('The output material doesn''t match the design mix.');
      end if;
      v_material := v_mix.output_material;
      select * into v_mat from public.materials where code = v_material;
      if app_private.positive(p_entry, 'bucketCapacity', 'Bucket capacity') <> v_mat.bucket_capacity then
        perform app_private.fail('The bucket capacity of ' || v_material || ' has changed since this entry was typed. Discard it and enter it again.');
      end if;
      v_qty := round(app_private.amount(p_entry, 'buckets', 'Number of buckets', 10000) * v_mat.bucket_capacity, 3);
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 100000);
      perform app_private.require_qty(p_entry, v_qty, 'Quantity (cu.m)');
      -- What each component takes out of stock is worked out here from the mix, never taken from
      -- the device (same rule as buildBlending: the rounding remainder goes to the last component).
      select jsonb_agg(jsonb_build_object('materialCode', c ->> 'materialCode', 'percent', (c ->> 'percent')::numeric,
                         'quantity', round(v_qty * (c ->> 'percent')::numeric / 100, 3)) order by n)
        into v_comp from jsonb_array_elements(v_mix.components) with ordinality as t(c, n);
      select coalesce(sum((c ->> 'quantity')::numeric), 0) into v_sum
        from jsonb_array_elements(v_comp) with ordinality as t(c, n) where n < jsonb_array_length(v_comp);
      v_comp := jsonb_set(v_comp, array[(jsonb_array_length(v_comp) - 1)::text, 'quantity'], to_jsonb(v_qty - v_sum));
      p_entry := jsonb_set(p_entry, '{components}', v_comp);
      v_material := null;
    when 'issuance' then
      -- A withdrawal against one line of a requisition slip (RS) or project PO; partial issues
      -- are allowed, but never more than what's still to be issued.
      select * into v_req from public.requisitions where id = (p_entry ->> 'requisitionId')::uuid for update;
      if not found then perform app_private.fail('That RS/PO doesn''t exist.'); end if;
      if v_req.status <> 'open' then
        perform app_private.fail(v_req.doc_type || '# ' || v_req.doc_number || ' is ' || v_req.status || '.');
      end if;
      v_index := app_private.num(p_entry, 'lineIndex', 'Line')::integer;
      v_line := v_req.lines -> v_index;
      if v_line is null then perform app_private.fail('That line isn''t on the RS/PO.'); end if;
      v_material := v_line ->> 'materialCode';
      if p_entry ->> 'materialCode' is distinct from v_material or p_entry ->> 'unit' is distinct from v_line ->> 'unit' then
        perform app_private.fail(v_req.doc_type || '# ' || v_req.doc_number || ' has changed. Discard this entry and enter it again.');
      end if;
      perform app_private.text_field(p_entry, 'slipNumber', 'Withdrawal slip #', 30, false);
      -- F-IM-2.1b withdrawal slip: the WS No. is used once; the slip's tonnes give the cu.m out of stock.
      if coalesce(p_entry ->> 'slipNumber', '') <> '' then
        v_form := app_private.form_number(p_entry ->> 'slipNumber', 'WS No.');
        p_entry := jsonb_set(p_entry, '{slipNumber}', to_jsonb(v_form));
        if exists (select 1 from public.ledger l
                    where l.type = 'issuance' and l.entry ->> 'slipNumber' = v_form
                      and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)) then
          perform app_private.fail('WS No. ' || v_form || ' is already encoded.');
        end if;
      end if;
      perform app_private.text_field(p_entry, 'addressProject', 'Address / Project', 150, false);
      perform app_private.text_field(p_entry, 'driver', 'Driver', 100, false);
      perform app_private.text_field(p_entry, 'helper', 'Helper', 100, false);
      perform app_private.text_field(p_entry, 'checkedBy', 'Checked & measured by', 100, false);
      perform app_private.text_field(p_entry, 'approvedBy', 'Approved by', 100, false);
      if coalesce(jsonb_typeof(p_entry -> 'length'), 'null') <> 'null' then perform app_private.amount(p_entry, 'length', 'Length', 100); end if;
      if coalesce(jsonb_typeof(p_entry -> 'width'), 'null') <> 'null' then perform app_private.amount(p_entry, 'width', 'Width', 100); end if;
      if coalesce(jsonb_typeof(p_entry -> 'height'), 'null') <> 'null' then perform app_private.amount(p_entry, 'height', 'Height', 100); end if;
      perform app_private.text_field(p_entry, 'plateNumber', 'Plate number', 20, false);
      perform app_private.text_field(p_entry, 'receivedBy', 'Received by', 100, false);
      v_qty := app_private.amount(p_entry, 'issuedQty', 'Quantity issued', 100000);
      select coalesce(sum((l.entry ->> 'issuedQty')::numeric), 0) into v_issued
        from public.ledger l
       where l.requisition_id = v_req.id and l.type = 'issuance' and (l.entry ->> 'lineIndex')::integer = v_index
         and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id);
      if v_issued + v_qty > (v_line ->> 'quantity')::numeric + 0.0005 then
        perform app_private.fail('Only ' || trim_scale(round((v_line ->> 'quantity')::numeric - v_issued, 3)) || ' ' || (v_line ->> 'unit')
          || ' of ' || v_material || ' is left to issue on ' || v_req.doc_type || '# ' || v_req.doc_number || '.');
      end if;
      select * into v_mat from public.materials where code = v_material;
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 100000);
      if v_line ->> 'unit' = 'ton' then
        if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> v_mat.unit_weight then
          perform app_private.fail('The unit weight of ' || v_material
            || ' has changed since this entry was typed. Discard it and enter it again.');
        end if;
        perform app_private.require_qty(p_entry, v_qty / v_mat.unit_weight, 'Quantity (cu.m)');
      else
        perform app_private.require_qty(p_entry, v_qty, 'Quantity (cu.m)');
      end if;
      if p_entry ? 'tons' then
        if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> v_mat.unit_weight then
          perform app_private.fail('The unit weight of ' || v_material
            || ' has changed since this entry was typed. Discard it and enter it again.');
        end if;
        perform app_private.require_qty(p_entry,
          app_private.amount(p_entry, 'tons', 'Tonnes', 100000) / v_mat.unit_weight, 'Quantity (cu.m)');
      end if;
  end case;

  insert into public.ledger (id, type, date, entry, material_code, qdr_number, customer_code, sales_order_id,
                             po_id, requisition_id, created_by, created_by_name, client_created_at)
  values (p_id, v_type, v_date, p_entry, v_material, nullif(v_qdr, ''), v_customer, v_order,
          v_po.id, v_req.id, v_actor.id, v_actor.display_name, coalesce(p_client_created_at, now()))
  on conflict (id) do nothing;
  return 'created';
end $$;

-- Creates an RS/PO for issuance (no id) or updates one (id). Staff create; leads also edit.
create or replace function public.save_requisition(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
  v_type text := p ->> 'docType';
  v_number text := app_private.doc_number(p ->> 'docNumber', 'RS/PO #');
  v_before public.requisitions;
  v_row public.requisitions;
  v_lines jsonb;
  v_kind text;
  v_used record;
begin
  if v_type is null or v_type not in ('RS', 'PO') then perform app_private.fail('Choose RS or PO.'); end if;
  select kind into v_kind from public.requesting_units where code = p ->> 'unitCode';
  if v_kind is null then perform app_private.fail('Choose who is requesting.'); end if;
  if v_type = 'RS' and v_kind <> 'plant' then perform app_private.fail('An RS is for a plant; use a PO for a project site.'); end if;
  if v_type = 'PO' and v_kind <> 'project' then perform app_private.fail('A PO is for a project site; use an RS for a plant.'); end if;
  v_lines := app_private.check_lines(p -> 'lines', array['raw', 'product', 'byproduct', 'blended'], 'issuance', true);
  perform app_private.text_field(p, 'requestedBy', 'Requested by', 100, false);
  perform app_private.text_field(p, 'approvedBy', 'Approved by', 100, false);
  if coalesce(p ->> 'id', '') = '' then
    if exists (select 1 from public.requisitions where doc_type = v_type and doc_number = v_number) then
      perform app_private.fail(v_type || '# ' || v_number || ' already exists.');
    end if;
    insert into public.requisitions (doc_type, doc_number, unit_code, date, date_needed, requested_by, approved_by, lines,
                                     notes, created_by, created_by_name, updated_by)
    values (v_type, v_number, p ->> 'unitCode', app_private.parse_date(p ->> 'date', 'Date'),
            case when coalesce(p ->> 'dateNeeded', '') = '' then null else app_private.parse_date(p ->> 'dateNeeded', 'Date needed') end,
            trim(coalesce(p ->> 'requestedBy', '')), trim(coalesce(p ->> 'approvedBy', '')), v_lines,
            left(coalesce(p ->> 'notes', ''), 300), v_actor.id, v_actor.display_name, v_actor.id)
    returning * into v_row;
    perform app_private.audit(v_actor, 'requisition.create', 'requisition', v_row.id::text,
      'Created ' || v_type || '# ' || v_number, null, to_jsonb(v_row));
    return v_row.id;
  end if;
  if not (v_actor.roles && array['admin', 'manager', 'inventoryController']) then perform app_private.deny(); end if;
  select * into v_before from public.requisitions where id = (p ->> 'id')::uuid for update;
  if not found then perform app_private.fail('RS/PO not found.'); end if;
  if v_before.status = 'cancelled' then perform app_private.fail('A cancelled RS/PO can''t be changed.'); end if;
  if (v_type <> v_before.doc_type or v_number <> v_before.doc_number)
     and exists (select 1 from public.requisitions where doc_type = v_type and doc_number = v_number) then
    perform app_private.fail(v_type || '# ' || v_number || ' already exists.');
  end if;
  -- Lines already issued from must keep their material and unit, and can't drop below what was issued.
  for v_used in
    select (l.entry ->> 'lineIndex')::integer as idx, sum((l.entry ->> 'issuedQty')::numeric) as issued
      from public.ledger l
     where l.requisition_id = v_before.id and l.type = 'issuance'
       and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)
     group by 1
  loop
    if v_lines -> v_used.idx is null
       or v_lines -> v_used.idx ->> 'materialCode' <> v_before.lines -> v_used.idx ->> 'materialCode'
       or v_lines -> v_used.idx ->> 'unit' <> v_before.lines -> v_used.idx ->> 'unit' then
      perform app_private.fail('Item ' || (v_used.idx + 1) || ' has withdrawals: its material and unit can''t change.');
    end if;
    if (v_lines -> v_used.idx ->> 'quantity')::numeric < v_used.issued then
      perform app_private.fail('Item ' || (v_used.idx + 1) || ': ' || v_used.issued || ' is already issued.');
    end if;
  end loop;
  update public.requisitions
     set doc_type = v_type, doc_number = v_number, unit_code = p ->> 'unitCode', date = app_private.parse_date(p ->> 'date', 'Date'),
         date_needed = case when coalesce(p ->> 'dateNeeded', '') = '' then null else app_private.parse_date(p ->> 'dateNeeded', 'Date needed') end,
         requested_by = trim(coalesce(p ->> 'requestedBy', '')), approved_by = trim(coalesce(p ->> 'approvedBy', '')),
         lines = v_lines, notes = left(coalesce(p ->> 'notes', ''), 300), updated_at = now(), updated_by = v_actor.id
   where id = v_before.id
  returning * into v_row;
  perform app_private.audit(v_actor, 'requisition.update', 'requisition', v_row.id::text,
    'Updated ' || v_type || '# ' || v_number, to_jsonb(v_before), to_jsonb(v_row));
  return v_row.id;
end $$;

revoke execute on all functions in schema app_private from public, anon, authenticated;
