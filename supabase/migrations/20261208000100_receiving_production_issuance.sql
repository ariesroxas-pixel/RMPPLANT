-- v2: Receiving (purchase orders), Production (hauling to the crusher, loader bucket form with an
-- optional Mobile Automation source), Issuance (requisition slips / project POs and withdrawals),
-- and a critical stock level per material. Billing is no longer used by the app; its tables stay.

-- ---------- materials and settings ----------

alter table public.materials add column critical_level numeric not null default 0 check (critical_level >= 0);
alter table public.company_settings add column mobile_automation_enabled boolean not null default false;

-- ---------- receiving: purchase orders ----------

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  po_number text not null unique check (po_number ~ '^[A-Z0-9][A-Z0-9 ./#_-]{0,39}$'),
  supplier_code text not null references public.suppliers (code),
  date date not null,
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 20),
  status text not null default 'open' check (status in ('open', 'closed', 'cancelled')),
  notes text not null default '' check (char_length(notes) <= 300),
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- ---------- issuance: requesting units, requisitions ----------

create table public.requesting_units (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 100),
  kind text not null check (kind in ('plant', 'project')),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);
insert into public.requesting_units (code, name, kind) values
  ('BATCHING', 'Batching Plant', 'plant'),
  ('ASPHALT', 'Asphalt Plant', 'plant'),
  ('CPS', 'Concrete Product Solutions', 'plant');

-- RS = requisition slip (Batching Plant, Asphalt Plant, Concrete Product Solutions);
-- PO = purchase order from a project site.
create table public.requisitions (
  id uuid primary key default gen_random_uuid(),
  doc_type text not null check (doc_type in ('RS', 'PO')),
  doc_number text not null check (doc_number ~ '^[A-Z0-9][A-Z0-9 ./#_-]{0,39}$'),
  unit_code text not null references public.requesting_units (code),
  date date not null,
  date_needed date,
  requested_by text not null default '' check (char_length(requested_by) <= 100),
  approved_by text not null default '' check (char_length(approved_by) <= 100),
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 20),
  status text not null default 'open' check (status in ('open', 'closed', 'cancelled')),
  notes text not null default '' check (char_length(notes) <= 300),
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid,
  unique (doc_type, doc_number)
);

-- ---------- ledger: withdrawals, links to POs and requisitions ----------

alter table public.ledger drop constraint ledger_type_check;
alter table public.ledger add constraint ledger_type_check check (
  type in ('opening', 'delivery', 'hauling', 'feed', 'production', 'waste', 'blending', 'issuance', 'adjustment', 'reversal'));
alter table public.ledger add column po_id uuid references public.purchase_orders (id);
alter table public.ledger add column requisition_id uuid references public.requisitions (id);
create index ledger_po on public.ledger (po_id) where po_id is not null;
create index ledger_requisition on public.ledger (requisition_id) where requisition_id is not null;

-- ---------- read permissions ----------

do $$
declare t text;
begin
  foreach t in array array['purchase_orders', 'requesting_units', 'requisitions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_active_user())', t || '_read', t);
  end loop;
end $$;

alter publication supabase_realtime add table public.purchase_orders, public.requesting_units, public.requisitions;

-- ---------- functions ----------

create or replace function app_private.ledger_deltas(e jsonb) returns jsonb
language sql immutable as $$
  select case
    when e ->> 'type' in ('opening', 'delivery', 'production', 'waste', 'adjustment') then
      jsonb_build_array(jsonb_build_object('materialCode', e ->> 'materialCode', 'quantity', (e ->> 'quantity')::numeric))
    when e ->> 'type' in ('feed', 'hauling', 'issuance') then
      jsonb_build_array(jsonb_build_object('materialCode', e ->> 'materialCode', 'quantity', -(e ->> 'quantity')::numeric))
    when e ->> 'type' = 'blending' then
      (select coalesce(jsonb_agg(jsonb_build_object('materialCode', c ->> 'materialCode', 'quantity', -(c ->> 'quantity')::numeric)), '[]'::jsonb)
         from jsonb_array_elements(e -> 'components') c)
      || jsonb_build_array(jsonb_build_object('materialCode', e ->> 'outputMaterial', 'quantity', (e ->> 'quantity')::numeric))
    when e ->> 'type' = 'reversal' then e -> 'lines'
  end
$$;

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
     and ((v_rec ? 'bucket_capacity' and (v_rec ->> 'bucket_capacity')::numeric <> (v_before ->> 'bucket_capacity')::numeric)
          or (v_rec ? 'unit_weight' and (v_rec ->> 'unit_weight')::numeric <> (v_before ->> 'unit_weight')::numeric)) then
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
  end case;

  insert into public.ledger (id, type, date, entry, material_code, qdr_number, customer_code, sales_order_id,
                             po_id, requisition_id, created_by, created_by_name, client_created_at)
  values (p_id, v_type, v_date, p_entry, v_material, nullif(v_qdr, ''), v_customer, v_order,
          v_po.id, v_req.id, v_actor.id, v_actor.display_name, coalesce(p_client_created_at, now()))
  on conflict (id) do nothing;
  return 'created';
end $$;

-- Line items: [{materialCode, quantity}] for POs, [{materialCode, description, quantity, unit}] for RS/PO.
create or replace function app_private.check_lines(p_lines jsonb, p_types text[], p_use text, p_with_unit boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  l jsonb;
  v_out jsonb := '[]'::jsonb;
  v_codes text[] := '{}';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 20 then
    perform app_private.fail('Add 1 to 20 items.');
  end if;
  for l in select * from jsonb_array_elements(p_lines) loop
    perform app_private.material_of_type(l ->> 'materialCode', p_types, p_use);
    if not p_with_unit and (l ->> 'materialCode') = any (v_codes) then
      perform app_private.fail('Each material can appear only once.');
    end if;
    v_codes := v_codes || (l ->> 'materialCode');
    if p_with_unit then
      if coalesce(l ->> 'unit', '') not in ('cu.m', 'ton') then perform app_private.fail('Unit must be cu.m or ton.'); end if;
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'materialCode', l ->> 'materialCode',
        'description', app_private.text_field(l, 'description', 'Item description', 100, false),
        'quantity', app_private.amount(l, 'quantity', 'Quantity', 1000000),
        'unit', l ->> 'unit'));
    else
      v_out := v_out || jsonb_build_array(jsonb_build_object(
        'materialCode', l ->> 'materialCode',
        'quantity', app_private.amount(l, 'quantity', 'Quantity (cu.m)', 1000000)));
    end if;
  end loop;
  return v_out;
end $$;

create or replace function app_private.doc_number(value text, label text) returns text
language plpgsql immutable as $$
declare v text := upper(regexp_replace(trim(coalesce(value, '')), '\s+', ' ', 'g'));
begin
  if v !~ '^[A-Z0-9][A-Z0-9 ./#_-]{0,39}$' then
    perform app_private.fail(label || ': up to 40 letters, digits, spaces and . / # _ -');
  end if;
  return v;
end $$;

-- Creates a PO (no id) or updates one (id). Staff create; leads also edit.
create or replace function public.save_purchase_order(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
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
  if coalesce(p ->> 'id', '') = '' then
    if exists (select 1 from public.purchase_orders where po_number = v_number) then
      perform app_private.fail('PO# ' || v_number || ' already exists.');
    end if;
    insert into public.purchase_orders (po_number, supplier_code, date, lines, notes, created_by, created_by_name, updated_by)
    values (v_number, p ->> 'supplierCode', app_private.parse_date(p ->> 'date', 'PO date'), v_lines,
            left(coalesce(p ->> 'notes', ''), 300), v_actor.id, v_actor.display_name, v_actor.id)
    returning * into v_row;
    perform app_private.audit(v_actor, 'purchaseOrder.create', 'purchaseOrder', v_row.id::text,
      'Created PO# ' || v_number, null, to_jsonb(v_row));
    return v_row.id;
  end if;
  if not (v_actor.roles && array['admin', 'manager', 'inventoryController']) then perform app_private.deny(); end if;
  select * into v_before from public.purchase_orders where id = (p ->> 'id')::uuid for update;
  if not found then perform app_private.fail('PO not found.'); end if;
  if v_before.status = 'cancelled' then perform app_private.fail('A cancelled PO can''t be changed.'); end if;
  -- Materials already delivered against the PO must stay on it, with the same supplier.
  select string_agg(distinct l.material_code, ', ') into v_missing from public.ledger l
   where l.po_id = v_before.id and l.type = 'delivery'
     and not exists (select 1 from jsonb_array_elements(v_lines) x where x ->> 'materialCode' = l.material_code);
  if v_missing is not null then perform app_private.fail('Deliveries of ' || v_missing || ' are already on this PO.'); end if;
  if v_before.supplier_code <> p ->> 'supplierCode' and exists (select 1 from public.ledger where po_id = v_before.id) then
    perform app_private.fail('The supplier can''t change once deliveries are recorded.');
  end if;
  if v_number <> v_before.po_number and exists (select 1 from public.purchase_orders where po_number = v_number) then
    perform app_private.fail('PO# ' || v_number || ' already exists.');
  end if;
  update public.purchase_orders
     set po_number = v_number, supplier_code = p ->> 'supplierCode', date = app_private.parse_date(p ->> 'date', 'PO date'),
         lines = v_lines, notes = left(coalesce(p ->> 'notes', ''), 300), updated_at = now(), updated_by = v_actor.id
   where id = v_before.id
  returning * into v_row;
  perform app_private.audit(v_actor, 'purchaseOrder.update', 'purchaseOrder', v_row.id::text,
    'Updated PO# ' || v_number, to_jsonb(v_before), to_jsonb(v_row));
  return v_row.id;
end $$;

create or replace function public.set_purchase_order_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
  v_row public.purchase_orders;
begin
  select * into v_row from public.purchase_orders where id = p_id for update;
  if not found then perform app_private.fail('PO not found.'); end if;
  if p_status not in ('open', 'closed', 'cancelled') then perform app_private.fail('Unknown status.'); end if;
  if v_row.status = 'cancelled' then perform app_private.fail('A cancelled PO can''t be reopened.'); end if;
  if p_status = 'cancelled' and exists (select 1 from public.ledger where po_id = p_id) then
    perform app_private.fail('Deliveries are recorded on this PO: close it instead.');
  end if;
  update public.purchase_orders set status = p_status, updated_at = now(), updated_by = v_actor.id where id = p_id;
  perform app_private.audit(v_actor, 'purchaseOrder.status', 'purchaseOrder', p_id::text,
    'PO# ' || v_row.po_number || ': ' || v_row.status || ' → ' || p_status,
    jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status));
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
  v_lines := app_private.check_lines(p -> 'lines', array['product', 'byproduct', 'blended'], 'issuance', true);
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

create or replace function public.set_requisition_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
  v_row public.requisitions;
begin
  select * into v_row from public.requisitions where id = p_id for update;
  if not found then perform app_private.fail('RS/PO not found.'); end if;
  if p_status not in ('open', 'closed', 'cancelled') then perform app_private.fail('Unknown status.'); end if;
  if v_row.status = 'cancelled' then perform app_private.fail('A cancelled RS/PO can''t be reopened.'); end if;
  if p_status = 'cancelled' and exists (select 1 from public.ledger where requisition_id = p_id) then
    perform app_private.fail('Withdrawals are recorded on this RS/PO: close it instead.');
  end if;
  update public.requisitions set status = p_status, updated_at = now(), updated_by = v_actor.id where id = p_id;
  perform app_private.audit(v_actor, 'requisition.status', 'requisition', p_id::text,
    v_row.doc_type || '# ' || v_row.doc_number || ': ' || v_row.status || ' → ' || p_status,
    jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status));
end $$;

create or replace function public.save_company_settings(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin']);
  v_before jsonb := (select to_jsonb(s) from public.company_settings s where id = 1);
begin
  update public.company_settings set
    company_name = coalesce(p ->> 'company_name', ''), address = coalesce(p ->> 'address', ''),
    tin = coalesce(p ->> 'tin', ''), phone = coalesce(p ->> 'phone', ''), email = coalesce(p ->> 'email', ''),
    site_location = coalesce(p ->> 'site_location', ''), vat_enabled = coalesce((p ->> 'vat_enabled')::boolean, false),
    vat_rate = coalesce((p ->> 'vat_rate')::numeric, 12), invoice_footer = coalesce(p ->> 'invoice_footer', ''),
    mobile_automation_enabled = coalesce((p ->> 'mobile_automation_enabled')::boolean, false),
    updated_at = now(), updated_by = v_actor.id
  where id = 1;
  perform app_private.audit(v_actor, 'settings.update', 'settings', 'company', 'Updated company settings',
    v_before - 'id', (select to_jsonb(s) - 'id' from public.company_settings s where id = 1));
end $$;

-- ---------- who may call what ----------

revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app_private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
grant execute on function public.setup_needed() to anon;
