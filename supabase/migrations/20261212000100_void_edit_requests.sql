-- Void and edit with Admin approval (docs: Corrections).
--   * Every encoder (Staff/MIC, Inventory Controller, Manager, Admin) can ask to VOID or EDIT a saved
--     entry (delivery, LBB, LBA, waste, blending, withdrawal slip), a purchase order or an RS/PO.
--   * Only an Admin approves, and never their own request. Stock adjustments are unchanged
--     (Manager or Admin).
--   * Approving a void writes reversal entries; approving an edit reverses the original entries
--     and records the corrected ones with the same checks as a new entry (validated again on
--     submit, so a bad edit is refused at once). Saved PO and RS/PO changes and cancellations now
--     go through the same requests.

alter table public.adjustment_requests drop constraint adjustment_requests_kind_check;
alter table public.adjustment_requests add constraint adjustment_requests_kind_check
  check (kind in ('adjustment', 'reversal', 'void', 'edit', 'document-void', 'document-edit'));
alter table public.adjustment_requests drop constraint adjustment_requests_mode_check;
alter table public.adjustment_requests add constraint adjustment_requests_mode_check
  check (mode in ('change', 'count', 'reversal', 'void', 'edit'));
alter table public.adjustment_requests
  add column entry_ids uuid[] not null default '{}',
  add column payload jsonb,
  add column doc_kind text check (doc_kind in ('purchaseOrder', 'requisition')),
  add column doc_id uuid,
  add column result_entry_ids uuid[] not null default '{}';
create index adjustment_requests_pending on public.adjustment_requests (status) where status = 'pending';

-- Encoders see their own requests (leads and auditors already see all).
create policy requests_read_own on public.adjustment_requests for select to authenticated
  using (requested_by = auth.uid() and public.is_active_user());

-- ---------- ledger corrections ----------

-- Entries a void/edit can touch: saved field entries that are not reversed and not on another pending request.
create or replace function app_private.correctable_entries(p_ids uuid[], p_request uuid default null)
returns setof public.ledger language plpgsql stable security definer set search_path = public as $$
declare
  v_row public.ledger;
  v_id uuid;
begin
  if p_ids is null or cardinality(p_ids) = 0 then perform app_private.fail('Choose the entry to correct.'); end if;
  if cardinality(p_ids) > 30 then perform app_private.fail('At most 30 entries per request.'); end if;
  foreach v_id in array p_ids loop
    select * into v_row from public.ledger where id = v_id;
    if not found then perform app_private.fail('Entry not found. If it was encoded offline, wait for it to sync.'); end if;
    if v_row.type in ('opening', 'adjustment', 'reversal') then
      perform app_private.fail('Opening balances, adjustments and reversals can''t be voided or edited.');
    end if;
    if exists (select 1 from public.ledger where reversed_entry_id = v_id) then
      perform app_private.fail('That entry is already voided.');
    end if;
    if exists (select 1 from public.invoiced_hauls where haul_id = v_id) then
      perform app_private.fail('That haul is on an invoice. Void the invoice first.');
    end if;
    if exists (select 1 from public.adjustment_requests r
                where r.status = 'pending' and r.id is distinct from p_request
                  and (r.entry_id = v_id or v_id = any (r.entry_ids))) then
      perform app_private.fail('A void or edit of that entry is already waiting for approval.');
    end if;
    return next v_row;
  end loop;
end $$;

-- Reverses the entries and records the corrected ones (as the current user). Returns
-- {reversals: [ids], created: [ids]}.
create or replace function app_private.apply_correction(
  v_actor public.profiles, p_ids uuid[], p_new jsonb, p_request uuid, p_note text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.manila_today();
  v_row public.ledger;
  v_reversals uuid[] := '{}';
  v_created uuid[] := '{}';
  v_id uuid;
  v_new jsonb;
  v_first public.ledger;
begin
  perform app_private.require_period_open(v_today);
  for v_row in select * from app_private.correctable_entries(p_ids, p_request) loop
    if v_first.id is null then v_first := v_row; end if;
    perform 1 from public.ledger where id = v_row.id for update;
    v_id := gen_random_uuid();
    insert into public.ledger (id, type, date, entry, reversed_entry_id, created_by, created_by_name, client_created_at)
    values (v_id, 'reversal', v_today,
            jsonb_build_object('type', 'reversal', 'date', v_today, 'reversedEntryId', v_row.id, 'reversedType', v_row.type,
              'lines', (select coalesce(jsonb_agg(jsonb_build_object('materialCode', d ->> 'materialCode',
                                                   'quantity', -(d ->> 'quantity')::numeric)), '[]'::jsonb)
                          from jsonb_array_elements(app_private.ledger_deltas(v_row.entry)) d),
              'requestId', p_request, 'note', left(coalesce(p_note, ''), 300)),
            v_row.id, v_actor.id, v_actor.display_name, now());
    v_reversals := v_reversals || v_id;
  end loop;

  if p_new is not null then
    if jsonb_typeof(p_new) <> 'array' or jsonb_array_length(p_new) = 0 or jsonb_array_length(p_new) > 30 then
      perform app_private.fail('The corrected entry is missing.');
    end if;
    for v_new in select * from jsonb_array_elements(p_new) loop
      if jsonb_typeof(v_new) <> 'object' or not exists (
           select 1 from public.ledger where id = any (p_ids) and type = v_new ->> 'type') then
        perform app_private.fail('An edit must keep the same kind of entry.');
      end if;
      v_id := gen_random_uuid();
      perform public.record_entry(v_id,
        (v_new - array['createdBy', 'createdByName', 'createdAt', 'requestId', 'reversedEntryId', 'replacesEntryIds'])
          || jsonb_build_object('replacesEntryIds', to_jsonb(p_ids)),
        now());
      -- The corrected entry stays under the person who encoded the original.
      update public.ledger set created_by = v_first.created_by, created_by_name = v_first.created_by_name
       where id = v_id;
      v_created := v_created || v_id;
    end loop;
  end if;
  return jsonb_build_object('reversals', to_jsonb(v_reversals), 'created', to_jsonb(v_created));
end $$;

-- ---------- purchase orders and RS/PO ----------

-- Changes a saved PO (applied when an Admin approves the edit).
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
  select * into v_before from public.purchase_orders where id = (p ->> 'id')::uuid for update;
  if not found then perform app_private.fail('PO not found.'); end if;
  if v_before.status = 'cancelled' then perform app_private.fail('A cancelled PO can''t be changed.'); end if;
  -- Materials already delivered against the PO must stay on it, with the same supplier.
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
         lines = v_lines, notes = left(coalesce(p ->> 'notes', ''), 300), updated_at = now(), updated_by = v_actor.id
   where id = v_before.id
  returning * into v_row;
  perform app_private.audit(v_actor, 'purchaseOrder.update', 'purchaseOrder', v_row.id::text,
    'Updated PO# ' || v_number, to_jsonb(v_before), to_jsonb(v_row));
  return v_row.id;
end $$;

-- Changes a saved RS/PO (applied when an Admin approves the edit).
create or replace function app_private.update_requisition(v_actor public.profiles, p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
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

-- Cancels (voids) a PO or RS/PO; only when nothing un-voided is recorded on it.
create or replace function app_private.void_document(v_actor public.profiles, p_kind text, p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_po public.purchase_orders;
  v_req public.requisitions;
begin
  if p_kind = 'purchaseOrder' then
    select * into v_po from public.purchase_orders where id = p_id for update;
    if not found then perform app_private.fail('PO not found.'); end if;
    if v_po.status = 'cancelled' then perform app_private.fail('PO# ' || v_po.po_number || ' is already void.'); end if;
    if exists (select 1 from public.ledger l where l.po_id = p_id
                and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)) then
      perform app_private.fail('Deliveries are recorded on PO# ' || v_po.po_number || '. Void them first, or close the PO.');
    end if;
    update public.purchase_orders set status = 'cancelled', updated_at = now(), updated_by = v_actor.id where id = p_id;
    perform app_private.audit(v_actor, 'purchaseOrder.status', 'purchaseOrder', p_id::text,
      'PO# ' || v_po.po_number || ': ' || v_po.status || ' → cancelled (void)',
      jsonb_build_object('status', v_po.status), jsonb_build_object('status', 'cancelled'));
    return 'PO# ' || v_po.po_number;
  elsif p_kind = 'requisition' then
    select * into v_req from public.requisitions where id = p_id for update;
    if not found then perform app_private.fail('RS/PO not found.'); end if;
    if v_req.status = 'cancelled' then
      perform app_private.fail(v_req.doc_type || '# ' || v_req.doc_number || ' is already void.');
    end if;
    if exists (select 1 from public.ledger l where l.requisition_id = p_id
                and not exists (select 1 from public.ledger r where r.reversed_entry_id = l.id)) then
      perform app_private.fail('Withdrawals are recorded on ' || v_req.doc_type || '# ' || v_req.doc_number
        || '. Void them first, or close it.');
    end if;
    update public.requisitions set status = 'cancelled', updated_at = now(), updated_by = v_actor.id where id = p_id;
    perform app_private.audit(v_actor, 'requisition.status', 'requisition', p_id::text,
      v_req.doc_type || '# ' || v_req.doc_number || ': ' || v_req.status || ' → cancelled (void)',
      jsonb_build_object('status', v_req.status), jsonb_build_object('status', 'cancelled'));
    return v_req.doc_type || '# ' || v_req.doc_number;
  end if;
  perform app_private.fail('Unknown document.');
end $$;

-- New POs only; a saved PO is changed through an edit request.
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
end $$;

-- New RS/POs only; a saved one is changed through an edit request.
create or replace function public.save_requisition(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'staff']);
  v_type text := p ->> 'docType';
  v_number text := app_private.doc_number(p ->> 'docNumber', 'RS/PO #');
  v_row public.requisitions;
  v_lines jsonb;
  v_kind text;
begin
  if coalesce(p ->> 'id', '') <> '' then
    perform app_private.fail('Changes to a saved RS/PO need Admin approval. Use Request edit.');
  end if;
  if v_type is null or v_type not in ('RS', 'PO') then perform app_private.fail('Choose RS or PO.'); end if;
  select kind into v_kind from public.requesting_units where code = p ->> 'unitCode';
  if v_kind is null then perform app_private.fail('Choose who is requesting.'); end if;
  if v_type = 'RS' and v_kind <> 'plant' then perform app_private.fail('An RS is for a plant; use a PO for a project site.'); end if;
  if v_type = 'PO' and v_kind <> 'project' then perform app_private.fail('A PO is for a project site; use an RS for a plant.'); end if;
  v_lines := app_private.check_lines(p -> 'lines', array['raw', 'product', 'byproduct', 'blended'], 'issuance', true);
  perform app_private.text_field(p, 'requestedBy', 'Requested by', 100, false);
  perform app_private.text_field(p, 'approvedBy', 'Approved by', 100, false);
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
end $$;

-- Open/close stays with the leads; cancelling (void) needs an approved request.
create or replace function public.set_purchase_order_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
  v_row public.purchase_orders;
begin
  select * into v_row from public.purchase_orders where id = p_id for update;
  if not found then perform app_private.fail('PO not found.'); end if;
  if p_status = 'cancelled' then perform app_private.fail('Voiding a PO needs Admin approval. Use Request void.'); end if;
  if p_status not in ('open', 'closed') then perform app_private.fail('Unknown status.'); end if;
  if v_row.status = 'cancelled' then perform app_private.fail('A void PO can''t be reopened.'); end if;
  update public.purchase_orders set status = p_status, updated_at = now(), updated_by = v_actor.id where id = p_id;
  perform app_private.audit(v_actor, 'purchaseOrder.status', 'purchaseOrder', p_id::text,
    'PO# ' || v_row.po_number || ': ' || v_row.status || ' → ' || p_status,
    jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status));
end $$;

create or replace function public.set_requisition_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
  v_row public.requisitions;
begin
  select * into v_row from public.requisitions where id = p_id for update;
  if not found then perform app_private.fail('RS/PO not found.'); end if;
  if p_status = 'cancelled' then perform app_private.fail('Voiding an RS/PO needs Admin approval. Use Request void.'); end if;
  if p_status not in ('open', 'closed') then perform app_private.fail('Unknown status.'); end if;
  if v_row.status = 'cancelled' then perform app_private.fail('A void RS/PO can''t be reopened.'); end if;
  update public.requisitions set status = p_status, updated_at = now(), updated_by = v_actor.id where id = p_id;
  perform app_private.audit(v_actor, 'requisition.status', 'requisition', p_id::text,
    v_row.doc_type || '# ' || v_row.doc_number || ': ' || v_row.status || ' → ' || p_status,
    jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status));
end $$;

-- ---------- requests ----------

create or replace function public.submit_adjustment_request(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.actor();
  v_kind text := p ->> 'kind';
  v_reason text := coalesce(nullif(p ->> 'reason', ''), case when v_kind in ('void', 'edit', 'document-void', 'document-edit')
                                                            then 'entry-error' end);
  v_entry public.ledger;
  v_ids uuid[];
  v_new jsonb;
  v_doc_kind text := p ->> 'docKind';
  v_doc_id uuid;
  v_payload jsonb;
  v_row public.adjustment_requests;
  v_encoders text[] := array['admin', 'manager', 'inventoryController', 'staff'];
begin
  if v_reason is null or v_reason not in ('survey', 'spillage', 'damage', 'measurement', 'waste-trueup', 'entry-error', 'other') then
    perform app_private.fail('Choose a reason.');
  end if;
  perform app_private.text_field(p, 'notes', 'Notes', 300, false);
  perform app_private.text_field(p, 'entrySummary', 'Summary', 300, false);

  if v_kind = 'adjustment' then
    if not (v_actor.roles && array['admin', 'manager', 'inventoryController', 'auditor']) then perform app_private.deny(); end if;
    perform app_private.material_of_type(p ->> 'materialCode', array['raw', 'product', 'byproduct', 'blended'], 'an adjustment');
    if coalesce(p ->> 'mode', '') not in ('change', 'count') then perform app_private.fail('Unknown adjustment type.'); end if;
    if app_private.num(p, 'quantity', 'Quantity') = 0 then perform app_private.fail('The adjustment can''t be 0.'); end if;
    insert into public.adjustment_requests (kind, mode, material_code, quantity, counted_quantity, book_quantity, reason, notes,
                                            requested_by, requested_by_name)
    values ('adjustment', p ->> 'mode', p ->> 'materialCode', (p ->> 'quantity')::numeric,
            (p ->> 'countedQuantity')::numeric, (p ->> 'bookQuantity')::numeric, v_reason, coalesce(p ->> 'notes', ''),
            v_actor.id, v_actor.display_name)
    returning * into v_row;

  elsif v_kind in ('reversal', 'void', 'edit') then
    if not (v_actor.roles && (v_encoders || case when v_kind = 'edit' then '{}'::text[] else array['auditor'] end)) then
      perform app_private.deny();
    end if;
    if v_kind = 'reversal' then
      v_ids := array[(p ->> 'entryId')::uuid];
    else
      if jsonb_typeof(p -> 'entryIds') is distinct from 'array' then perform app_private.fail('Choose the entry to correct.'); end if;
      select coalesce(array_agg(distinct x::uuid), '{}') into v_ids from jsonb_array_elements_text(p -> 'entryIds') x;
    end if;
    -- Checks the entries (raises when one can't be corrected).
    select * into v_entry from app_private.correctable_entries(v_ids) limit 1;
    perform count(*) from app_private.correctable_entries(v_ids);
    if v_kind = 'edit' then
      v_new := p -> 'entries';
      if trim(coalesce(p ->> 'notes', '')) = '' then perform app_private.fail('Say what was wrong (notes).'); end if;
      -- Dry run: the corrected entries must pass the same checks as a new entry, with the
      -- originals already voided. Rolled back by the custom error below.
      begin
        perform app_private.apply_correction(v_actor, v_ids, coalesce(v_new, '[]'::jsonb), null, '');
        raise exception using errcode = 'ZV001', message = 'dry run';
      exception when sqlstate 'ZV001' then null;
      end;
    end if;
    insert into public.adjustment_requests (kind, mode, reason, notes, entry_id, entry_ids, entry_type, entry_summary, lines,
                                            payload, requested_by, requested_by_name)
    values (v_kind, case when v_kind = 'edit' then 'edit' when v_kind = 'void' then 'void' else 'reversal' end,
            v_reason, coalesce(p ->> 'notes', ''), v_entry.id, v_ids, v_entry.type,
            left(coalesce(p ->> 'entrySummary', ''), 300),
            (select coalesce(jsonb_agg(jsonb_build_object('materialCode', d ->> 'materialCode', 'quantity', -(d ->> 'quantity')::numeric)), '[]'::jsonb)
               from public.ledger l, jsonb_array_elements(app_private.ledger_deltas(l.entry)) d where l.id = any (v_ids)),
            v_new, v_actor.id, v_actor.display_name)
    returning * into v_row;

  elsif v_kind in ('document-void', 'document-edit') then
    if not (v_actor.roles && v_encoders) then perform app_private.deny(); end if;
    v_doc_id := nullif(p ->> 'docId', '')::uuid;
    if v_doc_kind = 'purchaseOrder' then
      if not exists (select 1 from public.purchase_orders where id = v_doc_id) then perform app_private.fail('PO not found.'); end if;
    elsif v_doc_kind = 'requisition' then
      if not exists (select 1 from public.requisitions where id = v_doc_id) then perform app_private.fail('RS/PO not found.'); end if;
    else
      perform app_private.fail('Unknown document.');
    end if;
    if exists (select 1 from public.adjustment_requests where doc_id = v_doc_id and status = 'pending') then
      perform app_private.fail('A void or edit of that document is already waiting for approval.');
    end if;
    if trim(coalesce(p ->> 'notes', '')) = '' then perform app_private.fail('Say why (notes).'); end if;
    if v_kind = 'document-edit' then
      v_payload := coalesce(p -> 'payload', '{}'::jsonb) || jsonb_build_object('id', v_doc_id);
    end if;
    -- Dry run with the same checks the approval will apply.
    begin
      if v_kind = 'document-void' then
        perform app_private.void_document(v_actor, v_doc_kind, v_doc_id);
      elsif v_doc_kind = 'purchaseOrder' then
        perform app_private.update_purchase_order(v_actor, v_payload);
      else
        perform app_private.update_requisition(v_actor, v_payload);
      end if;
      raise exception using errcode = 'ZV001', message = 'dry run';
    exception when sqlstate 'ZV001' then null;
    end;
    insert into public.adjustment_requests (kind, mode, reason, notes, entry_summary, doc_kind, doc_id, payload,
                                            requested_by, requested_by_name)
    values (v_kind, case when v_kind = 'document-edit' then 'edit' else 'void' end, v_reason, coalesce(p ->> 'notes', ''),
            left(coalesce(p ->> 'entrySummary', ''), 300), v_doc_kind, v_doc_id, v_payload, v_actor.id, v_actor.display_name)
    returning * into v_row;
  else
    perform app_private.fail('Unknown request type.');
  end if;
  perform app_private.audit(v_actor, 'adjustment.request', 'adjustmentRequest', v_row.id::text,
    left(coalesce(p ->> 'summary', 'Requested ' || v_kind), 300), null, to_jsonb(v_row));
  return v_row.id;
end $$;

create or replace function public.decide_adjustment_request(p_id uuid, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  v_req public.adjustment_requests;
  v_entry jsonb;
  v_ledger_id uuid;
  v_result jsonb;
  v_reversals uuid[] := '{}';
  v_created uuid[] := '{}';
  v_today date := public.manila_today();
  v_note text := left(trim(coalesce(p_note, '')), 300);
begin
  select * into v_req from public.adjustment_requests where id = p_id for update;
  if not found then perform app_private.fail('Request not found.'); end if;
  if v_req.status <> 'pending' then perform app_private.fail('That request has already been decided.'); end if;
  if v_req.requested_by = v_actor.id then perform app_private.deny('You can''t approve or reject your own request.'); end if;
  if v_req.kind <> 'adjustment' and not ('admin' = any (v_actor.roles)) then
    perform app_private.deny('Only an Admin can approve or reject a void or edit.');
  end if;
  if p_decision not in ('approved', 'rejected') then perform app_private.fail('Unknown decision.'); end if;

  if p_decision = 'approved' then
    if v_req.kind = 'adjustment' then
      perform app_private.require_period_open(v_today);
      v_ledger_id := gen_random_uuid();
      v_entry := jsonb_build_object('type', 'adjustment', 'date', v_today, 'materialCode', v_req.material_code,
        'quantity', v_req.quantity, 'reason', v_req.reason, 'requestId', v_req.id,
        'note', left(concat_ws(' / ', nullif(v_req.notes, ''), nullif(v_note, '')), 300));
      insert into public.ledger (id, type, date, entry, material_code, request_id, created_by, created_by_name, client_created_at)
      values (v_ledger_id, 'adjustment', v_today, v_entry, v_req.material_code, v_req.id, v_actor.id, v_actor.display_name, now());
    elsif v_req.kind in ('reversal', 'void', 'edit') then
      v_result := app_private.apply_correction(v_actor,
        case when cardinality(v_req.entry_ids) > 0 then v_req.entry_ids else array[v_req.entry_id] end,
        case when v_req.kind = 'edit' then v_req.payload end, v_req.id,
        concat_ws(' / ', nullif(v_req.notes, ''), nullif(v_note, '')));
      select coalesce(array_agg(x::uuid), '{}') into v_reversals from jsonb_array_elements_text(v_result -> 'reversals') x;
      select coalesce(array_agg(x::uuid), '{}') into v_created from jsonb_array_elements_text(v_result -> 'created') x;
      v_ledger_id := v_reversals[1];
    elsif v_req.kind = 'document-void' then
      perform app_private.void_document(v_actor, v_req.doc_kind, v_req.doc_id);
    elsif v_req.doc_kind = 'purchaseOrder' then
      perform app_private.update_purchase_order(v_actor, v_req.payload);
    else
      perform app_private.update_requisition(v_actor, v_req.payload);
    end if;
  end if;

  update public.adjustment_requests
     set status = p_decision, decided_by = v_actor.id, decided_by_name = v_actor.display_name, decided_at = now(),
         decision_note = v_note, ledger_entry_id = v_ledger_id, result_entry_ids = v_reversals || v_created
   where id = p_id;
  perform app_private.audit(v_actor,
    case when p_decision = 'approved' then 'adjustment.approve' else 'adjustment.reject' end,
    'adjustmentRequest', p_id::text,
    initcap(p_decision) || ' ' || v_req.kind || ' requested by ' || v_req.requested_by_name
      || case when v_req.entry_summary <> '' then ' (' || v_req.entry_summary || ')' else '' end
      || case when v_note <> '' then ': ' || v_note else '' end,
    jsonb_build_object('status', 'pending'),
    jsonb_build_object('status', p_decision, 'ledgerEntryId', v_ledger_id, 'entries', to_jsonb(v_reversals || v_created)));
end $$;

revoke execute on all functions in schema app_private from public, anon, authenticated;
