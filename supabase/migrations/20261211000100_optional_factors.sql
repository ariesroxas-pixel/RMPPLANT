-- Conversion factors are optional per material (docs: Materials & conversion factors).
--   * bucket_capacity (cu.m per loader bucket) and unit_weight (t per cu.m) may be blank; a material
--     can then be encoded only in the measure it has a factor for.
--   * The encoder chooses loader buckets or tonnes on the Loader Bucket Forms (LBB#/LBA#) and on the
--     Withdrawal Slip; the server converts with the material's factor and refuses a missing one.
--   * Clearing or changing a factor of an existing material is still Admin only.

alter table public.materials alter column bucket_capacity drop not null;
alter table public.materials alter column unit_weight drop not null;

create or replace function app_private.bucket_capacity_of(m public.materials) returns numeric
language plpgsql stable as $$
begin
  if m.bucket_capacity is null then
    perform app_private.fail(m.name || ' has no bucket capacity. Encode it in tonnes, or ask the Admin to set it in Materials.');
  end if;
  return m.bucket_capacity;
end $$;

create or replace function app_private.unit_weight_of(m public.materials) returns numeric
language plpgsql stable as $$
begin
  if m.unit_weight is null then
    perform app_private.fail(m.name || ' has no unit weight. Encode it in buckets, or ask the Admin to set it in Materials.');
  end if;
  return m.unit_weight;
end $$;

-- A number field that may be null or absent; positive when present.
create or replace function app_private.optional_positive(j jsonb, key text, label text) returns numeric
language plpgsql immutable as $$
begin
  if coalesce(jsonb_typeof(j -> key), 'null') = 'null' then return null; end if;
  return app_private.positive(j, key, label);
end $$;

-- Hour rows of a loader bucket form: [{slot: '07', buckets|tons: 12, note: ''}]; returns their total.
create or replace function app_private.check_hour_values(p_hours jsonb, p_key text) returns numeric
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
    if coalesce(jsonb_typeof(h -> p_key), 'null') = 'null' then
      if h ? (case when p_key = 'buckets' then 'tons' else 'buckets' end) then
        perform app_private.fail('The hourly counts must all be in the same measure.');
      end if;
    elsif jsonb_typeof(h -> p_key) <> 'number' or (h ->> p_key)::numeric < 0 or (h ->> p_key)::numeric > 1000 then
      perform app_private.fail('The quantity per hour must be a number from 0 to 1000.');
    else
      v_total := v_total + (h ->> p_key)::numeric;
    end if;
    perform app_private.text_field(h, 'note', 'Hour remarks', 200, false);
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
      if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> app_private.unit_weight_of(v_mat) then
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
      -- The unit weight is optional per material; the entry carries it exactly when the material has one.
      if app_private.optional_positive(p_entry, 'unitWeight', 'Unit weight') is distinct from v_mat.unit_weight then
        perform app_private.fail('The unit weight of ' || v_material
          || ' has changed since this entry was typed. Discard it and enter it again.');
      end if;
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 100000);
      if p_entry ->> 'method' = 'tonnes' then
        -- Encoded in tonnes (loader bucket form or Mobile Automation), converted with the unit weight.
        perform app_private.require_qty(p_entry,
          app_private.amount(p_entry, 'tons', 'Tonnes', 100000) / app_private.unit_weight_of(v_mat), 'Quantity (cu.m)');
      elsif coalesce(p_entry ->> 'method', 'buckets') = 'buckets' then
        if app_private.positive(p_entry, 'bucketCapacity', 'Bucket capacity') <> app_private.bucket_capacity_of(v_mat) then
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
      -- Hourly counts of a loader bucket form, in buckets or in tonnes (whichever the form was encoded in).
      if p_entry ? 'hours' then
        if not (p_entry ? 'formNumber') then
          perform app_private.fail('Hourly counts are only for loader bucket forms.');
        end if;
        if coalesce(p_entry ->> 'method', 'buckets') = 'buckets' then
          if abs(app_private.check_hour_values(p_entry -> 'hours', 'buckets') - (p_entry ->> 'buckets')::numeric) > 0.0011 then
            perform app_private.fail('The number of buckets doesn''t match the hourly counts.');
          end if;
        elsif abs(app_private.check_hour_values(p_entry -> 'hours', 'tons') - (p_entry ->> 'tons')::numeric) > 0.0011 then
          perform app_private.fail('The tonnes don''t match the hourly counts.');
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
      if app_private.positive(p_entry, 'bucketCapacity', 'Bucket capacity') <> app_private.bucket_capacity_of(v_mat) then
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
        if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> app_private.unit_weight_of(v_mat) then
          perform app_private.fail('The unit weight of ' || v_material
            || ' has changed since this entry was typed. Discard it and enter it again.');
        end if;
        perform app_private.require_qty(p_entry, v_qty / v_mat.unit_weight, 'Quantity (cu.m)');
      else
        perform app_private.require_qty(p_entry, v_qty, 'Quantity (cu.m)');
      end if;
      -- Withdrawal slip Qty/Vol: tonnes (÷ unit weight) or loader buckets (× bucket capacity).
      if coalesce(p_entry ->> 'method', 'tonnes') not in ('tonnes', 'buckets') then
        perform app_private.fail('Unknown measuring method.');
      end if;
      if p_entry ? 'tons' then
        if p_entry ->> 'method' = 'buckets' then perform app_private.fail('Unknown measuring method.'); end if;
        if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> app_private.unit_weight_of(v_mat) then
          perform app_private.fail('The unit weight of ' || v_material
            || ' has changed since this entry was typed. Discard it and enter it again.');
        end if;
        perform app_private.require_qty(p_entry,
          app_private.amount(p_entry, 'tons', 'Tonnes', 100000) / v_mat.unit_weight, 'Quantity (cu.m)');
      elsif p_entry ->> 'method' = 'buckets' then
        if app_private.positive(p_entry, 'bucketCapacity', 'Bucket capacity') <> app_private.bucket_capacity_of(v_mat) then
          perform app_private.fail('The bucket capacity of ' || v_material
            || ' has changed since this entry was typed. Discard it and enter it again.');
        end if;
        perform app_private.require_qty(p_entry,
          app_private.amount(p_entry, 'buckets', 'Number of buckets', 10000) * v_mat.bucket_capacity, 'Quantity (cu.m)');
      end if;
  end case;

  insert into public.ledger (id, type, date, entry, material_code, qdr_number, customer_code, sales_order_id,
                             po_id, requisition_id, created_by, created_by_name, client_created_at)
  values (p_id, v_type, v_date, p_entry, v_material, nullif(v_qdr, ''), v_customer, v_order,
          v_po.id, v_req.id, v_actor.id, v_actor.display_name, coalesce(p_client_created_at, now()))
  on conflict (id) do nothing;
  return 'created';
end $$;

create or replace function app_private.save_master(v_actor public.profiles, p_kind text, p_record jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_table text;
  v_key text := 'code';
  v_entity text;
  v_label text;
  v_allowed text[];
  v_rec jsonb := p_record;
  v_id text;
  v_before jsonb;
  v_after jsonb;
  v_cols text;
begin
  case p_kind
    when 'materials' then v_table := 'materials'; v_entity := 'material'; v_label := 'material';
      v_allowed := array['admin', 'manager', 'billing'];
    when 'materialCosts' then v_table := 'material_costs'; v_entity := 'materialCost'; v_label := 'standard cost';
      v_allowed := array['admin', 'manager'];
    when 'designMixes' then v_table := 'design_mixes'; v_entity := 'designMix'; v_label := 'design mix';
      v_allowed := array['admin', 'manager'];
    when 'suppliers' then v_table := 'suppliers'; v_entity := 'supplier'; v_label := 'supplier';
      v_allowed := array['admin', 'manager', 'inventoryController'];
    when 'haulers' then v_table := 'haulers'; v_entity := 'hauler'; v_label := 'hauler';
      v_allowed := array['admin', 'manager', 'inventoryController'];
    when 'operators' then v_table := 'operators'; v_entity := 'operator'; v_label := 'operator';
      v_allowed := array['admin', 'manager', 'inventoryController'];
    when 'trucks' then v_table := 'trucks'; v_key := 'id'; v_entity := 'truck'; v_label := 'truck';
      v_allowed := array['admin', 'manager', 'inventoryController'];
    when 'customers' then v_table := 'customers'; v_entity := 'customer'; v_label := 'customer';
      v_allowed := array['admin', 'manager', 'billing'];
    when 'requestingUnits' then v_table := 'requesting_units'; v_entity := 'requestingUnit'; v_label := 'requesting unit';
      v_allowed := array['admin', 'manager', 'inventoryController'];
    else perform app_private.fail('Unknown record type ' || coalesce(p_kind, '?') || '.');
  end case;
  if not (v_actor.roles && v_allowed) then perform app_private.deny(); end if;

  if p_kind = 'trucks' then
    v_rec := v_rec || jsonb_build_object('plate_number', upper(regexp_replace(trim(v_rec ->> 'plate_number'), '\s+', ' ', 'g')));
    v_rec := v_rec || jsonb_build_object('id', regexp_replace(v_rec ->> 'plate_number', '[^A-Z0-9]', '', 'g'));
  end if;
  v_id := v_rec ->> v_key;
  if coalesce(v_id, '') = '' then perform app_private.fail('Code is required.'); end if;
  execute format('select to_jsonb(t) from public.%I t where %I = $1', v_table, v_key) into v_before using v_id;

  -- Billing/Accounting may change only the selling price of an existing material.
  if p_kind = 'materials' and not (v_actor.roles && array['admin', 'manager']) then
    if v_before is null
       or app_private.strip_meta(v_before || v_rec) - 'selling_price' <> app_private.strip_meta(v_before) - 'selling_price' then
      perform app_private.deny('You can change the selling price only.');
    end if;
  end if;
  -- Conversion factors (bucket capacity, unit weight) of an existing material: Admin only.
  if p_kind = 'materials' and v_before is not null and not ('admin' = any (v_actor.roles))
     and ((v_rec ? 'bucket_capacity'
           and (v_rec ->> 'bucket_capacity')::numeric is distinct from (v_before ->> 'bucket_capacity')::numeric)
          or (v_rec ? 'unit_weight'
           and (v_rec ->> 'unit_weight')::numeric is distinct from (v_before ->> 'unit_weight')::numeric)) then
    perform app_private.deny('Only an Admin can change conversion factors (bucket capacity, unit weight).');
  end if;
  -- A design mix's recipe can't change once saved (past blending entries must match it).
  if p_kind = 'designMixes' then
    perform app_private.validate_mix(v_rec);
    if v_before is not null and (v_before -> 'components' <> v_rec -> 'components'
                                 or v_before ->> 'output_material' <> v_rec ->> 'output_material') then
      perform app_private.fail('Mix ' || v_id || ' already exists with a different recipe. Recipes can''t change; use a new mix code.');
    end if;
  end if;

  v_rec := coalesce(v_before, '{}'::jsonb) || v_rec || jsonb_build_object(
    'updated_at', now(), 'updated_by', v_actor.id,
    'created_at', coalesce(v_before -> 'created_at', to_jsonb(now())),
    'created_by', coalesce(v_before -> 'created_by', to_jsonb(v_actor.id)));
  -- Only the columns present in the record, so omitted optional fields get their defaults.
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = v_table and v_rec ? column_name;
  execute format(
    'insert into public.%1$I (%3$s) select %3$s from jsonb_populate_record(null::public.%1$I, $1)
       on conflict (%2$I) do update set (%3$s) = (select %3$s from jsonb_populate_record(null::public.%1$I, $1))',
    v_table, v_key, v_cols) using v_rec;
  execute format('select to_jsonb(t) from public.%I t where %I = $1', v_table, v_key) into v_after using v_id;

  perform app_private.audit(v_actor, v_entity || case when v_before is null then '.create' else '.update' end, v_entity, v_id,
    case when v_before is null then 'Created ' else 'Updated ' end || v_label || ' '
      || coalesce(v_after ->> 'name', v_after ->> 'plate_number', v_id),
    v_before, v_after);
end $$;

revoke execute on all functions in schema app_private from public, anon, authenticated;
