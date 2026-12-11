-- Operations v3 (requests from the plant, Dec 2026):
--   * Automatic series: LBB-000001, LBA-000001, WS-000001, ADJ-000001 (never reset).
--   * Receiving and withdrawals measured by LxWxH (cu.m) or by weighbridge / truck scale
--     (loaded − empty = net tonnes ÷ unit weight = cu.m).
--   * Truck body length / width / height (the capacity used for LxWxH).
--   * PO lines carry a unit price; a PO can name its RS# reference.
--   * Announcements posted by the Head (Manager) or Admin.

-- ---------- series ----------

create sequence app_private.series_lbb;
create sequence app_private.series_lba;
create sequence app_private.series_ws;
create sequence app_private.series_adj;

-- Next number of a series, e.g. LBB-000001. Skips numbers already typed by hand.
create or replace function app_private.next_series(p_kind text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v text;
begin
  loop
    v := p_kind || '-' || lpad(nextval(case p_kind
      when 'LBB' then 'app_private.series_lbb' when 'LBA' then 'app_private.series_lba'
      when 'WS' then 'app_private.series_ws' when 'ADJ' then 'app_private.series_adj' end::regclass)::text, 6, '0');
    exit when not exists (
      select 1 from public.ledger
       where (p_kind = 'LBB' and type = 'feed' and entry ->> 'formNumber' = v)
          or (p_kind = 'LBA' and type = 'production' and entry ->> 'formNumber' = v)
          or (p_kind = 'WS' and type = 'issuance' and entry ->> 'slipNumber' = v))
      and not exists (select 1 from public.adjustment_requests where number = v);
  end loop;
  return v;
end $$;

alter table public.adjustment_requests add column number text unique;

create or replace function app_private.number_adjustment() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'adjustment' and new.number is null then new.number := app_private.next_series('ADJ'); end if;
  return new;
end $$;
create trigger adjustment_requests_number before insert on public.adjustment_requests
  for each row execute function app_private.number_adjustment();

-- The approved adjustment in the ledger (and so the MUR) carries the ADJ number.
create or replace function app_private.adjustment_entry_number() returns trigger
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  if new.type = 'adjustment' and new.request_id is not null then
    select number into v from public.adjustment_requests where id = new.request_id;
    if v is not null then new.entry := new.entry || jsonb_build_object('adjustmentNumber', v); end if;
  end if;
  return new;
end $$;
create trigger ledger_adjustment_number before insert on public.ledger
  for each row execute function app_private.adjustment_entry_number();

-- ---------- trucks, purchase orders, announcements ----------

alter table public.trucks
  add column body_length numeric check (body_length > 0 and body_length <= 30),
  add column body_width numeric check (body_width > 0 and body_width <= 10),
  add column body_height numeric check (body_height > 0 and body_height <= 10);

alter table public.purchase_orders add column rs_reference text not null default '' check (char_length(rs_reference) <= 40);

create table public.announcements (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 120),
  body text not null default '' check (char_length(body) <= 2000),
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text not null default ''
);
alter table public.announcements enable row level security;
create policy announcements_read on public.announcements for select to authenticated using (public.is_active_user());
grant select on public.announcements to authenticated;
alter publication supabase_realtime add table public.announcements;

create or replace function public.save_announcement(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  v_row public.announcements;
  v_title text := trim(coalesce(p ->> 'title', ''));
begin
  if v_title = '' then perform app_private.fail('Enter a title.'); end if;
  perform app_private.text_field(p, 'title', 'Title', 120, true);
  perform app_private.text_field(p, 'body', 'Announcement', 2000, false);
  if coalesce(p ->> 'id', '') = '' then
    insert into public.announcements (title, body, pinned, created_by, created_by_name)
    values (v_title, trim(coalesce(p ->> 'body', '')), coalesce((p ->> 'pinned')::boolean, false), v_actor.id, v_actor.display_name)
    returning * into v_row;
    perform app_private.audit(v_actor, 'announcement.create', 'announcement', v_row.id::text, 'Posted: ' || v_title, null, to_jsonb(v_row));
  else
    update public.announcements set title = v_title, body = trim(coalesce(p ->> 'body', '')),
           pinned = coalesce((p ->> 'pinned')::boolean, false)
     where id = (p ->> 'id')::uuid returning * into v_row;
    if not found then perform app_private.fail('Announcement not found.'); end if;
    perform app_private.audit(v_actor, 'announcement.update', 'announcement', v_row.id::text, 'Updated: ' || v_title, null, to_jsonb(v_row));
  end if;
  return v_row.id;
end $$;

create or replace function public.delete_announcement(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  v_row public.announcements;
begin
  delete from public.announcements where id = p_id returning * into v_row;
  if not found then perform app_private.fail('Announcement not found.'); end if;
  perform app_private.audit(v_actor, 'announcement.delete', 'announcement', p_id::text, 'Removed: ' || v_row.title, to_jsonb(v_row), null);
end $$;

-- PO lines: {materialCode, quantity, unitPrice?}; RS/PO lines unchanged.
create or replace function app_private.check_lines(p_lines jsonb, p_types text[], p_use text, p_with_unit boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  l jsonb;
  v_out jsonb := '[]'::jsonb;
  v_codes text[] := '{}';
  v_price numeric;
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
      v_price := null;
      if coalesce(jsonb_typeof(l -> 'unitPrice'), 'null') <> 'null' then
        if jsonb_typeof(l -> 'unitPrice') <> 'number' or (l ->> 'unitPrice')::numeric < 0
           or (l ->> 'unitPrice')::numeric > 10000000 then
          perform app_private.fail('Price per item must be a number from 0.');
        end if;
        v_price := round((l ->> 'unitPrice')::numeric, 2);
      end if;
      v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
        'materialCode', l ->> 'materialCode',
        'quantity', app_private.amount(l, 'quantity', 'Quantity (cu.m)', 1000000),
        'unitPrice', v_price)));
    end if;
  end loop;
  return v_out;
end $$;

-- The RS# reference of a PO (create and approved edits).
create or replace function app_private.po_reference() returns trigger
language plpgsql as $$
begin
  new.rs_reference := upper(trim(coalesce(new.rs_reference, '')));
  return new;
end $$;
create trigger purchase_orders_reference before insert or update on public.purchase_orders
  for each row execute function app_private.po_reference();

create or replace function public.save_purchase_order(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
  v_row public.purchase_orders;
  v_number text := app_private.doc_number(p ->> 'poNumber', 'PO#');
  v_lines jsonb;
begin
  if coalesce(p ->> 'id', '') <> '' then
    perform app_private.fail('Changes to a saved PO need Admin approval. Use Request edit.');
  end if;
  if not exists (select 1 from public.suppliers where code = p ->> 'supplierCode') then
    perform app_private.fail('Supplier doesn''t exist.');
  end if;
  v_lines := app_private.check_lines(p -> 'lines', array['raw'], 'a purchase order', false);
  perform app_private.text_field(p, 'rsReference', 'RS# reference', 40, false);
  if exists (select 1 from public.purchase_orders where po_number = v_number) then
    perform app_private.fail('PO# ' || v_number || ' already exists.');
  end if;
  insert into public.purchase_orders (po_number, supplier_code, date, lines, notes, rs_reference, created_by, created_by_name, updated_by)
  values (v_number, p ->> 'supplierCode', app_private.parse_date(p ->> 'date', 'PO date'), v_lines,
          left(coalesce(p ->> 'notes', ''), 300), coalesce(p ->> 'rsReference', ''), v_actor.id, v_actor.display_name, v_actor.id)
  returning * into v_row;
  perform app_private.audit(v_actor, 'purchaseOrder.create', 'purchaseOrder', v_row.id::text,
    'Created PO# ' || v_number, null, to_jsonb(v_row));
  return v_row.id;
end $$;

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

-- ---------- record_entry: series and measuring methods ----------

-- The checks written so far stay in app_private.record_entry_checked; public.record_entry
-- now fills the automatic numbers and checks LxWxH / weighbridge first.
alter function public.record_entry(uuid, jsonb, timestamptz) set schema app_private;
alter function app_private.record_entry(uuid, jsonb, timestamptz) rename to record_entry_checked;

-- LxWxH or weighbridge fields of a delivery or withdrawal; returns the cu.m they give.
create or replace function app_private.measured_volume(p_entry jsonb, p_mat public.materials) returns numeric
language plpgsql stable as $$
declare
  v_method text := p_entry ->> 'volumeMethod';
  v_net numeric;
begin
  if v_method = 'measure' then
    return round(app_private.amount(p_entry, 'length', 'Length (m)', 30) * app_private.amount(p_entry, 'width', 'Width (m)', 10)
                 * app_private.amount(p_entry, 'height', 'Height (m)', 10), 3);
  elsif v_method = 'weighbridge' then
    v_net := app_private.amount(p_entry, 'loadedWeight', 'Weight with load (t)', 200)
             - app_private.amount(p_entry, 'emptyWeight', 'Weight of empty truck (t)', 200);
    if v_net <= 0 then perform app_private.fail('The loaded weight must be more than the empty truck.'); end if;
    if abs(app_private.num(p_entry, 'netWeight', 'Weight of goods') - v_net) > 0.0011 then
      perform app_private.fail('Weight of goods must be the loaded weight minus the empty truck.');
    end if;
    if app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> app_private.unit_weight_of(p_mat) then
      perform app_private.fail('The unit weight of ' || p_mat.name || ' has changed since this entry was typed. Enter it again.');
    end if;
    return round(v_net / p_mat.unit_weight, 3);
  end if;
  perform app_private.fail('Choose how the volume was measured: LxWxH or weighbridge.');
end $$;

create or replace function public.record_entry(p_id uuid, p_entry jsonb, p_client_created_at timestamptz)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
  v_type text := p_entry ->> 'type';
  v_mat public.materials;
  v_req public.requisitions;
  v_line jsonb;
  v_qty numeric;
  v_form text;
begin
  if exists (select 1 from public.ledger where id = p_id) then return 'exists'; end if;

  -- Automatic LBB# / LBA#: every entry of one form (same formGroup) shares the number.
  if v_type in ('feed', 'production') and p_entry ? 'hours' and trim(coalesce(p_entry ->> 'formNumber', '')) = '' then
    if coalesce(p_entry ->> 'formGroup', '') <> '' then
      select l.entry ->> 'formNumber' into v_form from public.ledger l
       where l.type = v_type and l.entry ->> 'formGroup' = p_entry ->> 'formGroup' limit 1;
    end if;
    v_form := coalesce(v_form, app_private.next_series(case when v_type = 'feed' then 'LBB' else 'LBA' end));
    p_entry := jsonb_set(p_entry, '{formNumber}', to_jsonb(v_form));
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

  if v_type = 'issuance' and trim(coalesce(p_entry ->> 'slipNumber', '')) = '' then
    p_entry := jsonb_set(p_entry, '{slipNumber}', to_jsonb(app_private.next_series('WS')));
  end if;

  return app_private.record_entry_checked(p_id, p_entry, p_client_created_at);
end $$;

-- ---------- RS/PO: address / project, shown on the withdrawal slip ----------

alter table public.requisitions add column project text not null default '' check (char_length(project) <= 150);

alter function public.save_requisition(jsonb) set schema app_private;
alter function app_private.save_requisition(jsonb) rename to save_requisition_base;
alter function app_private.update_requisition(public.profiles, jsonb) rename to update_requisition_base;

create or replace function public.save_requisition(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform app_private.text_field(p, 'project', 'Address / project', 150, false);
  v_id := app_private.save_requisition_base(p);
  update public.requisitions set project = trim(coalesce(p ->> 'project', '')) where id = v_id;
  return v_id;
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
