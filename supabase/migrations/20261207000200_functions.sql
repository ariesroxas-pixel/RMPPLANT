-- CP Inventory: every write goes through these functions (called from the app with supabase.rpc).
-- Each one checks the caller's role, validates the data and writes its audit entry in the same
-- transaction, so audited data can't change without an audit entry. Helpers live in the
-- app_private schema, which the API doesn't expose.

create schema if not exists app_private;
revoke all on schema app_private from public, anon, authenticated;

-- ---------- helpers ----------

create or replace function app_private.fail(message text) returns void
language plpgsql as $$
begin
  raise exception using message = message, errcode = 'P0001';
end $$;

create or replace function app_private.deny(message text default 'You don''t have permission to do that.')
returns void language plpgsql as $$
begin
  raise exception using message = message, errcode = '42501';
end $$;

-- The signed-in, active user (raises when signed out or deactivated).
create or replace function app_private.actor() returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles;
begin
  select * into p from public.profiles where id = auth.uid() and active;
  if not found then
    perform app_private.deny('You must be signed in with an active account.');
  end if;
  return p;
end $$;

create or replace function app_private.require_role(wanted text[]) returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles;
begin
  p := app_private.actor();
  if not (p.roles && wanted) then perform app_private.deny(); end if;
  return p;
end $$;

create or replace function app_private.strip_meta(j jsonb) returns jsonb
language sql immutable as $$
  select case when j is null then null
    else j - array['created_at', 'created_by', 'updated_at', 'updated_by', 'created_by_name'] end
$$;

-- snake_case keys → camelCase, so audit details read like the app's field names.
create or replace function app_private.camel(j jsonb) returns jsonb
language sql immutable as $$
  select case when j is null or jsonb_typeof(j) <> 'object' then j else (
    select coalesce(jsonb_object_agg(
      lower(substr(k, 1, 1)) || substr(replace(initcap(replace(k, '_', ' ')), ' ', ''), 2), v), '{}'::jsonb)
    from jsonb_each(j) as e(k, v)) end
$$;

create or replace function app_private.audit(
  who public.profiles, action text, entity_type text, entity_id text, summary text,
  before jsonb default null, after jsonb default null
) returns void language sql security definer set search_path = public as $$
  insert into public.audit_logs (action, entity_type, entity_id, summary, before, after, user_id, user_name)
  values (action, entity_type, entity_id, left(summary, 500),
          app_private.camel(app_private.strip_meta(before)), app_private.camel(app_private.strip_meta(after)),
          who.id, who.display_name)
$$;

create or replace function app_private.num(j jsonb, key text, label text) returns numeric
language plpgsql immutable as $$
begin
  if j -> key is null or jsonb_typeof(j -> key) <> 'number' then
    perform app_private.fail(label || ' must be a number.');
  end if;
  return (j ->> key)::numeric;
end $$;

create or replace function app_private.positive(j jsonb, key text, label text) returns numeric
language plpgsql immutable as $$
declare v numeric := app_private.num(j, key, label);
begin
  if v <= 0 then perform app_private.fail(label || ' must be greater than 0.'); end if;
  return v;
end $$;

-- Positive and below a sane ceiling (catches typos like 1e300 or an extra zero row of digits).
create or replace function app_private.amount(j jsonb, key text, label text, ceiling numeric) returns numeric
language plpgsql immutable as $$
declare v numeric := app_private.positive(j, key, label);
begin
  if v >= ceiling then perform app_private.fail(label || ' is too large.'); end if;
  return v;
end $$;

-- The device works a quantity out to 3 decimals; it must match what the factors give.
create or replace function app_private.require_qty(j jsonb, expected numeric, label text) returns void
language plpgsql immutable as $$
begin
  if abs(app_private.num(j, 'quantity', label) - round(expected, 3)) > 0.0011 then
    perform app_private.fail(label || ' doesn''t match the entry''s factors.');
  end if;
end $$;

create or replace function app_private.text_field(j jsonb, key text, label text, max_length int, required boolean)
returns text language plpgsql immutable as $$
declare v text := coalesce(j ->> key, '');
begin
  if required and trim(v) = '' then perform app_private.fail(label || ' is required.'); end if;
  if char_length(v) > max_length then
    perform app_private.fail(label || ': at most ' || max_length || ' characters.');
  end if;
  return v;
end $$;

create or replace function app_private.material_of_type(code text, types text[], use_for text) returns void
language plpgsql stable security definer set search_path = public as $$
declare t text;
begin
  select type into t from public.materials where materials.code = material_of_type.code;
  if t is null then perform app_private.fail('Material ' || coalesce(code, '?') || ' doesn''t exist.'); end if;
  if not (t = any (types)) then perform app_private.fail(code || ' can''t be used for ' || use_for || '.'); end if;
end $$;

create or replace function app_private.require_period_open(d date) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_last text;
begin
  if d < date '2000-01-01' then perform app_private.fail('The date is too far in the past.'); end if;
  -- Nothing may be dated on or before the last closed month, even in a month that never had a
  -- period row: that would change balances the closed snapshots were taken from.
  select max(month) into v_last from public.periods where status = 'closed';
  if v_last is not null and to_char(d, 'YYYY-MM') <= v_last then
    perform app_private.fail('Entries up to ' || to_char((v_last || '-01')::date, 'FMMonth YYYY')
      || ' are closed. Ask a Manager to reopen the month.');
  end if;
  if exists (select 1 from public.periods where month = to_char(d, 'YYYY-MM') and status = 'closed') then
    perform app_private.fail(to_char(d, 'FMMonth YYYY') || ' is closed. Ask a Manager to reopen it.');
  end if;
end $$;

create or replace function app_private.parse_date(value text, label text) returns date
language plpgsql immutable as $$
begin
  if value is null or value !~ '^\d{4}-\d{2}-\d{2}$' then perform app_private.fail(label || ' must be YYYY-MM-DD.'); end if;
  return value::date;
exception when datetime_field_overflow or invalid_datetime_format then
  perform app_private.fail(label || ' is not a real date.');
end $$;

-- How an entry changes stock (same as ledgerDeltas in src/lib/ledger/entries.ts).
create or replace function app_private.ledger_deltas(e jsonb) returns jsonb
language sql immutable as $$
  select case
    when e ->> 'type' in ('opening', 'delivery', 'production', 'waste', 'adjustment') then
      jsonb_build_array(jsonb_build_object('materialCode', e ->> 'materialCode', 'quantity', (e ->> 'quantity')::numeric))
    when e ->> 'type' in ('feed', 'hauling') then
      jsonb_build_array(jsonb_build_object('materialCode', e ->> 'materialCode', 'quantity', -(e ->> 'quantity')::numeric))
    when e ->> 'type' = 'blending' then
      (select coalesce(jsonb_agg(jsonb_build_object('materialCode', c ->> 'materialCode', 'quantity', -(c ->> 'quantity')::numeric)), '[]'::jsonb)
         from jsonb_array_elements(e -> 'components') c)
      || jsonb_build_array(jsonb_build_object('materialCode', e ->> 'outputMaterial', 'quantity', (e ->> 'quantity')::numeric))
    when e ->> 'type' = 'reversal' then e -> 'lines'
  end
$$;

create or replace function app_private.next_number(counter text) returns integer
language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  insert into public.counters (name, next) values (counter, 1) on conflict (name) do nothing;
  -- Row lock: concurrent callers wait, so numbers never repeat; a rolled-back caller
  -- rolls the counter back too, so there are no gaps.
  update public.counters set next = next + 1 where name = counter returning next - 1 into n;
  return n;
end $$;

-- ---------- users ----------

-- Who may run first-run setup. Add your email in the Supabase SQL editor before opening /setup:
--   insert into app_private.setup_emails (email) values ('you@example.com');
-- ('*' allows anyone; the local development database uses it.) Without this, whoever signed up
-- first could make themselves Admin.
create table if not exists app_private.setup_emails (email text primary key);

create or replace function public.setup_needed() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.profiles where 'admin' = any (roles))
$$;

create or replace function public.bootstrap_first_admin(p_display_name text, p_position text, p_roles text[])
returns void language plpgsql security definer set search_path = public as $$
declare
  v_email text;
  v_profile public.profiles;
begin
  if auth.uid() is null then perform app_private.deny('Sign in first.'); end if;
  perform pg_advisory_xact_lock(hashtext('cp-inventory-bootstrap'));
  if not public.setup_needed() then perform app_private.deny('Setup is already complete.'); end if;
  select email into v_email from auth.users where id = auth.uid();
  if not exists (select 1 from app_private.setup_emails where email in ('*', lower(v_email))) then
    perform app_private.deny('This email isn''t allowed to run setup. See "First-run setup" in docs/GO_LIVE.md.');
  end if;
  insert into public.profiles (id, display_name, email, position, roles, active, must_change_password, created_by, updated_by)
  values (auth.uid(), trim(p_display_name), lower(v_email), trim(coalesce(p_position, '')),
          array(select distinct r from unnest(array['admin'] || coalesce(p_roles, '{}')) r), true, false, auth.uid(), auth.uid())
  returning * into v_profile;
  perform app_private.audit(v_profile, 'user.bootstrap', 'user', v_profile.id::text,
    'First-run setup: ' || v_profile.display_name || ' created as Admin', null, to_jsonb(v_profile));
end $$;

create or replace function public.admin_create_profile(
  p_user_id uuid, p_display_name text, p_position text, p_roles text[], p_active boolean
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin']);
  v_email text;
  v_profile public.profiles;
begin
  select email into v_email from auth.users where id = p_user_id;
  if v_email is null then perform app_private.fail('That login doesn''t exist.'); end if;
  if exists (select 1 from public.profiles where id = p_user_id) then
    perform app_private.fail('That user already has a record.');
  end if;
  insert into public.profiles (id, display_name, email, position, roles, active, must_change_password, created_by, updated_by)
  values (p_user_id, trim(p_display_name), lower(v_email), trim(coalesce(p_position, '')), p_roles, p_active, true,
          v_actor.id, v_actor.id)
  returning * into v_profile;
  perform app_private.audit(v_actor, 'user.create', 'user', p_user_id::text,
    'Created user ' || v_profile.display_name || ' (' || v_profile.email || ')', null, to_jsonb(v_profile));
end $$;

create or replace function public.admin_update_profile(
  p_user_id uuid, p_display_name text, p_position text, p_roles text[], p_active boolean
) returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles;
  v_before public.profiles;
  v_after public.profiles;
begin
  -- Admin changes run one at a time (lock every Admin row first), so two Admins demoting each
  -- other at the same moment can't leave the system without an Admin.
  perform 1 from public.profiles where 'admin' = any (roles) for update;
  v_actor := app_private.require_role(array['admin']);
  select * into v_before from public.profiles where id = p_user_id for update;
  if not found then perform app_private.fail('User not found.'); end if;
  -- Admins can't lock themselves out.
  if p_user_id = v_actor.id and (not ('admin' = any (p_roles)) or not p_active) then
    perform app_private.deny('You can''t remove your own Admin role or deactivate yourself.');
  end if;
  update public.profiles
     set display_name = trim(p_display_name), position = trim(coalesce(p_position, '')), roles = p_roles,
         active = p_active, updated_at = now(), updated_by = v_actor.id
   where id = p_user_id
  returning * into v_after;
  if not exists (select 1 from public.profiles where 'admin' = any (roles) and active) then
    perform app_private.deny('At least one active Admin must remain.');
  end if;
  perform app_private.audit(v_actor, 'user.update', 'user', p_user_id::text,
    'Updated user ' || v_after.display_name, to_jsonb(v_before), to_jsonb(v_after));
end $$;

create or replace function public.mark_password_changed() returns void
language plpgsql security definer set search_path = public as $$
declare v_actor public.profiles := app_private.actor();
begin
  update public.profiles set must_change_password = false, updated_at = now(), updated_by = v_actor.id
   where id = v_actor.id;
  perform app_private.audit(v_actor, 'user.passwordChanged', 'user', v_actor.id::text,
    v_actor.display_name || ' changed their password');
end $$;

-- ---------- master data ----------

create or replace function app_private.validate_mix(rec jsonb) returns void
language plpgsql stable security definer set search_path = public as $$
declare
  c jsonb;
  total numeric := 0;
  codes text[] := '{}';
begin
  perform app_private.material_of_type(rec ->> 'output_material', array['blended'], 'a design mix output');
  for c in select * from jsonb_array_elements(rec -> 'components') loop
    perform app_private.material_of_type(c ->> 'materialCode', array['product', 'byproduct'], 'blending');
    total := total + app_private.positive(c, 'percent', 'Percent');
    if c ->> 'materialCode' = any (codes) then perform app_private.fail('Each material can appear only once.'); end if;
    codes := codes || (c ->> 'materialCode');
  end loop;
  if abs(total - 100) > 0.01 then
    perform app_private.fail('Percentages must add up to 100 (now ' || round(total, 2) || ').');
  end if;
end $$;

-- Saves one master record (create or update). p_record uses the table's column names.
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

create or replace function public.save_master(p_kind text, p_record jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform app_private.save_master(app_private.actor(), p_kind, p_record);
end $$;

-- ---------- opening balances and the Excel import (one transaction: all or nothing) ----------

create or replace function app_private.record_opening(v_actor public.profiles, p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_code text := p ->> 'materialCode';
  v_qty numeric := app_private.num(p, 'quantity', 'Quantity (cu.m)');
  v_date date := app_private.parse_date(p ->> 'asOfDate', 'As-of date');
  v_id uuid := gen_random_uuid();
  v_entry jsonb;
begin
  if not ('admin' = any (v_actor.roles)) then perform app_private.deny('Only an Admin can import opening balances.'); end if;
  if v_qty < 0 then perform app_private.fail('Quantity (cu.m) can''t be negative.'); end if;
  perform app_private.material_of_type(v_code, array['raw', 'product', 'byproduct', 'blended'], 'an opening balance');
  perform app_private.require_period_open(v_date);
  if exists (select 1 from public.ledger where type = 'opening' and material_code = v_code) then
    perform app_private.fail(v_code || ' already has an opening balance. Use an adjustment to correct it.');
  end if;
  v_entry := jsonb_build_object('type', 'opening', 'materialCode', v_code, 'quantity', v_qty, 'date', v_date,
                                'note', 'Opening balance (import)');
  insert into public.ledger (id, type, date, entry, material_code, created_by, created_by_name, client_created_at)
  values (v_id, 'opening', v_date, v_entry, v_code, v_actor.id, v_actor.display_name, now());
  perform app_private.audit(v_actor, 'ledger.opening', 'ledger', v_id::text,
    'Opening balance ' || v_code || ': ' || v_qty || ' cu.m as of ' || v_date, null, v_entry);
end $$;

-- p_items: [{kind, record}] in dependency order; p_openings: [{materialCode, quantity, asOfDate}].
create or replace function public.import_master(p_items jsonb, p_openings jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  item jsonb;
  n integer := 0;
begin
  for item in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    perform app_private.save_master(v_actor, item ->> 'kind', item -> 'record');
    n := n + 1;
  end loop;
  for item in select * from jsonb_array_elements(coalesce(p_openings, '[]'::jsonb)) loop
    perform app_private.record_opening(v_actor, item);
    n := n + 1;
  end loop;
  return n;
end $$;

-- ---------- field entries (deliveries, hauling, loader bucket forms) ----------
-- Idempotent: the app generates the id, so an entry retried after a dropped connection is
-- saved once. References must exist but needn't be active (an entry typed offline must still
-- sync after a record was deactivated).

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
begin
  if exists (select 1 from public.ledger where id = p_id) then return 'exists'; end if;
  if v_type is null or v_type not in ('delivery', 'hauling', 'feed', 'production', 'waste', 'blending') then
    perform app_private.fail('Unknown entry type.');
  end if;
  v_date := app_private.parse_date(p_entry ->> 'date', 'Date');
  if v_date > public.manila_today() + 1 then perform app_private.fail('The date can''t be in the future.'); end if;
  perform app_private.require_period_open(v_date);
  perform app_private.text_field(p_entry, 'remarks', 'Remarks', 200, false);

  case v_type
    when 'delivery' then
      if not exists (select 1 from public.suppliers where code = p_entry ->> 'supplierCode') then
        perform app_private.fail('Supplier doesn''t exist.');
      end if;
      v_qdr := app_private.text_field(p_entry, 'qdrNumber', 'Q.DR#', 30, true);
      perform app_private.text_field(p_entry, 'plateNumber', 'Plate number', 20, true);
      v_material := p_entry ->> 'materialCode';
      perform app_private.material_of_type(v_material, array['raw'], 'deliveries');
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
      if not exists (select 1 from public.operators where code = p_entry ->> 'operatorCode') then
        perform app_private.fail('Operator doesn''t exist.');
      end if;
      perform app_private.text_field(p_entry, 'equipment', 'Loader / equipment no.', 30, false);
      v_material := p_entry ->> 'materialCode';
      perform app_private.material_of_type(v_material,
        case when v_type = 'feed' then array['raw'] else array['product', 'byproduct'] end,
        case when v_type = 'feed' then 'crusher feed' else 'production' end);
      select * into v_mat from public.materials where code = v_material;
      if app_private.positive(p_entry, 'bucketCapacity', 'Bucket capacity') <> v_mat.bucket_capacity
         or app_private.positive(p_entry, 'unitWeight', 'Unit weight') <> v_mat.unit_weight then
        perform app_private.fail('The bucket capacity or unit weight of ' || v_material
          || ' has changed since this entry was typed. Discard it and enter it again.');
      end if;
      perform app_private.amount(p_entry, 'quantity', 'Quantity (cu.m)', 100000);
      perform app_private.require_qty(p_entry,
        app_private.amount(p_entry, 'buckets', 'Number of buckets', 10000) * v_mat.bucket_capacity, 'Quantity (cu.m)');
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
  end case;

  insert into public.ledger (id, type, date, entry, material_code, qdr_number, customer_code, sales_order_id,
                             created_by, created_by_name, client_created_at)
  values (p_id, v_type, v_date, p_entry, v_material, nullif(v_qdr, ''), v_customer, v_order,
          v_actor.id, v_actor.display_name, coalesce(p_client_created_at, now()))
  on conflict (id) do nothing;
  return 'created';
end $$;

-- ---------- adjustments and reversals ----------

create or replace function public.submit_adjustment_request(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController', 'auditor']);
  v_kind text := p ->> 'kind';
  v_reason text := p ->> 'reason';
  v_entry public.ledger;
  v_id uuid;
  v_row public.adjustment_requests;
begin
  if v_reason is null or v_reason not in ('survey', 'spillage', 'damage', 'measurement', 'waste-trueup', 'entry-error', 'other') then
    perform app_private.fail('Choose a reason.');
  end if;
  perform app_private.text_field(p, 'notes', 'Notes', 300, false);
  if v_kind = 'adjustment' then
    perform app_private.material_of_type(p ->> 'materialCode', array['raw', 'product', 'byproduct', 'blended'], 'an adjustment');
    if coalesce(p ->> 'mode', '') not in ('change', 'count') then perform app_private.fail('Unknown adjustment type.'); end if;
    if app_private.num(p, 'quantity', 'Quantity') = 0 then perform app_private.fail('The adjustment can''t be 0.'); end if;
    insert into public.adjustment_requests (kind, mode, material_code, quantity, counted_quantity, book_quantity, reason, notes,
                                            requested_by, requested_by_name)
    values ('adjustment', p ->> 'mode', p ->> 'materialCode', (p ->> 'quantity')::numeric,
            (p ->> 'countedQuantity')::numeric, (p ->> 'bookQuantity')::numeric, v_reason, coalesce(p ->> 'notes', ''),
            v_actor.id, v_actor.display_name)
    returning * into v_row;
  elsif v_kind = 'reversal' then
    select * into v_entry from public.ledger where id = (p ->> 'entryId')::uuid;
    if not found then perform app_private.fail('Entry not found.'); end if;
    if v_entry.type in ('opening', 'reversal') then
      perform app_private.fail('Opening balances and reversals can''t be reversed; use an adjustment.');
    end if;
    if exists (select 1 from public.ledger where reversed_entry_id = v_entry.id) then
      perform app_private.fail('That entry has already been reversed.');
    end if;
    if exists (select 1 from public.invoiced_hauls where haul_id = v_entry.id) then
      perform app_private.fail('That haul is on an invoice. Void the invoice first.');
    end if;
    if exists (select 1 from public.adjustment_requests where entry_id = v_entry.id and status = 'pending') then
      perform app_private.fail('A reversal of that entry is already waiting for approval.');
    end if;
    -- The stock effect to reverse is computed here from the entry itself.
    insert into public.adjustment_requests (kind, mode, reason, notes, entry_id, entry_type, entry_summary, lines,
                                            requested_by, requested_by_name)
    values ('reversal', 'reversal', v_reason, coalesce(p ->> 'notes', ''), v_entry.id, v_entry.type,
            left(coalesce(p ->> 'entrySummary', ''), 300),
            (select jsonb_agg(jsonb_build_object('materialCode', d ->> 'materialCode', 'quantity', -(d ->> 'quantity')::numeric))
               from jsonb_array_elements(app_private.ledger_deltas(v_entry.entry)) d),
            v_actor.id, v_actor.display_name)
    returning * into v_row;
  else
    perform app_private.fail('Unknown request type.');
  end if;
  perform app_private.audit(v_actor, 'adjustment.request', 'adjustmentRequest', v_row.id::text,
    coalesce(p ->> 'summary', 'Requested ' || v_kind), null, to_jsonb(v_row));
  return v_row.id;
end $$;

create or replace function public.decide_adjustment_request(p_id uuid, p_decision text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  v_req public.adjustment_requests;
  v_entry jsonb;
  v_ledger_id uuid;
  v_today date := public.manila_today();
  v_note text := left(trim(coalesce(p_note, '')), 300);
begin
  select * into v_req from public.adjustment_requests where id = p_id for update;
  if not found then perform app_private.fail('Request not found.'); end if;
  if v_req.status <> 'pending' then perform app_private.fail('That request has already been decided.'); end if;
  if v_req.requested_by = v_actor.id then perform app_private.deny('You can''t approve or reject your own request.'); end if;
  if p_decision not in ('approved', 'rejected') then perform app_private.fail('Unknown decision.'); end if;

  if p_decision = 'approved' then
    perform app_private.require_period_open(v_today);
    v_ledger_id := gen_random_uuid();
    if v_req.kind = 'adjustment' then
      v_entry := jsonb_build_object('type', 'adjustment', 'date', v_today, 'materialCode', v_req.material_code,
        'quantity', v_req.quantity, 'reason', v_req.reason, 'requestId', v_req.id,
        'note', left(concat_ws(' / ', nullif(v_req.notes, ''), nullif(v_note, '')), 300));
      insert into public.ledger (id, type, date, entry, material_code, request_id, created_by, created_by_name, client_created_at)
      values (v_ledger_id, 'adjustment', v_today, v_entry, v_req.material_code, v_req.id, v_actor.id, v_actor.display_name, now());
    else
      if exists (select 1 from public.ledger where reversed_entry_id = v_req.entry_id) then
        perform app_private.fail('That entry has already been reversed.');
      end if;
      -- Serialize with create_invoice, which locks the haul's ledger row.
      perform 1 from public.ledger where id = v_req.entry_id for update;
      if exists (select 1 from public.invoiced_hauls where haul_id = v_req.entry_id) then
        perform app_private.fail('That haul is on an invoice. Void the invoice first.');
      end if;
      v_entry := jsonb_build_object('type', 'reversal', 'date', v_today, 'reversedEntryId', v_req.entry_id,
        'reversedType', v_req.entry_type, 'lines', v_req.lines, 'requestId', v_req.id,
        'note', left(concat_ws(' / ', nullif(v_req.notes, ''), nullif(v_note, '')), 300));
      insert into public.ledger (id, type, date, entry, request_id, reversed_entry_id, created_by, created_by_name, client_created_at)
      values (v_ledger_id, 'reversal', v_today, v_entry, v_req.id, v_req.entry_id, v_actor.id, v_actor.display_name, now());
    end if;
  end if;

  update public.adjustment_requests
     set status = p_decision, decided_by = v_actor.id, decided_by_name = v_actor.display_name, decided_at = now(),
         decision_note = v_note, ledger_entry_id = v_ledger_id
   where id = p_id;
  perform app_private.audit(v_actor,
    case when p_decision = 'approved' then 'adjustment.approve' else 'adjustment.reject' end,
    'adjustmentRequest', p_id::text,
    initcap(p_decision) || ' ' || v_req.kind || ' requested by ' || v_req.requested_by_name
      || case when v_note <> '' then ': ' || v_note else '' end,
    jsonb_build_object('status', 'pending'), jsonb_build_object('status', p_decision, 'ledgerEntryId', v_ledger_id));
end $$;

create or replace function public.withdraw_adjustment_request(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.actor();
  v_req public.adjustment_requests;
begin
  select * into v_req from public.adjustment_requests where id = p_id for update;
  if not found or v_req.requested_by <> v_actor.id then perform app_private.deny(); end if;
  if v_req.status <> 'pending' then perform app_private.fail('That request has already been decided.'); end if;
  update public.adjustment_requests
     set status = 'cancelled', decided_by = v_actor.id, decided_by_name = v_actor.display_name, decided_at = now()
   where id = p_id;
  perform app_private.audit(v_actor, 'adjustment.cancel', 'adjustmentRequest', p_id::text, 'Withdrew ' || v_req.kind || ' request',
    jsonb_build_object('status', 'pending'), jsonb_build_object('status', 'cancelled'));
end $$;

-- ---------- period closing ----------

create or replace function public.close_period(p_month text, p_balances jsonb, p_entry_count integer)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
  v_start date;
  v_existing public.periods;
begin
  if p_month !~ '^\d{4}-\d{2}$' then perform app_private.fail('Month must be YYYY-MM.'); end if;
  -- Entries saved while the month is being closed wait until it's done (then get refused).
  lock table public.ledger in share row exclusive mode;
  v_start := (p_month || '-01')::date;
  if p_month >= to_char(public.manila_today(), 'YYYY-MM') then
    perform app_private.fail('A month can be closed only after it ends.');
  end if;
  -- Months close in order: every earlier month with entries must already be closed.
  if exists (select 1 from public.ledger l where l.date < v_start
               and not exists (select 1 from public.periods p where p.month = to_char(l.date, 'YYYY-MM') and p.status = 'closed')) then
    perform app_private.fail('Close the earlier months first.');
  end if;
  select * into v_existing from public.periods where month = p_month for update;
  if found and v_existing.status = 'closed' then perform app_private.fail('That month is already closed.'); end if;
  insert into public.periods (month, status, balances, entry_count, closed_by, closed_by_name, closed_at)
  values (p_month, 'closed', coalesce(p_balances, '{}'::jsonb), coalesce(p_entry_count, 0), v_actor.id, v_actor.display_name, now())
  on conflict (month) do update
    set status = 'closed', balances = excluded.balances, entry_count = excluded.entry_count,
        closed_by = excluded.closed_by, closed_by_name = excluded.closed_by_name, closed_at = excluded.closed_at;
  perform app_private.audit(v_actor, 'period.close', 'period', p_month,
    'Closed ' || p_month || ' (' || coalesce(p_entry_count, 0) || ' entries)', null,
    jsonb_build_object('status', 'closed', 'balances', p_balances));
end $$;

create or replace function public.reopen_period(p_month text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
begin
  if not exists (select 1 from public.periods where month = p_month and status = 'closed') then
    perform app_private.fail('That month isn''t closed.');
  end if;
  if exists (select 1 from public.periods where month > p_month and status = 'closed') then
    perform app_private.fail('Only the most recently closed month can be reopened.');
  end if;
  update public.periods
     set status = 'open', reopened_by = v_actor.id, reopened_by_name = v_actor.display_name, reopened_at = now()
   where month = p_month;
  perform app_private.audit(v_actor, 'period.reopen', 'period', p_month, 'Reopened ' || p_month,
    jsonb_build_object('status', 'closed'), jsonb_build_object('status', 'open'));
end $$;

-- ---------- settings and alerts ----------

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
    updated_at = now(), updated_by = v_actor.id
  where id = 1;
  perform app_private.audit(v_actor, 'settings.update', 'settings', 'company', 'Updated company settings',
    v_before - 'id', (select to_jsonb(s) - 'id' from public.company_settings s where id = 1));
end $$;

create or replace function public.save_alert_settings(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin']);
  v_before jsonb := (select to_jsonb(s) from public.alert_settings s where id = 1);
begin
  update public.alert_settings set
    enabled = coalesce((p ->> 'enabled')::boolean, false), service_id = coalesce(p ->> 'service_id', ''),
    template_id = coalesce(p ->> 'template_id', ''), public_key = coalesce(p ->> 'public_key', ''),
    recipients = coalesce(p ->> 'recipients', ''), send_after_hour = coalesce((p ->> 'send_after_hour')::integer, 7),
    updated_at = now(), updated_by = v_actor.id
  where id = 1;
  perform app_private.audit(v_actor, 'settings.update', 'settings', 'alerts', 'Updated email alert settings',
    v_before - 'id', (select to_jsonb(s) - 'id' from public.alert_settings s where id = 1));
end $$;

-- Returns true only for the caller that created the alert (one digest per day).
create or replace function public.create_alert(
  p_id text, p_kind text, p_date date, p_subject text, p_message text, p_recipients text
) returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
  v_created boolean;
begin
  insert into public.alerts (id, kind, date, subject, message, recipients, created_by, created_by_name)
  values (p_id, p_kind, p_date, p_subject, p_message, p_recipients, v_actor.id, v_actor.display_name)
  on conflict (id) do nothing;
  get diagnostics v_created = row_count;
  return v_created;
end $$;

create or replace function public.finish_alert(p_id text, p_status text, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'inventoryController']);
begin
  if p_status not in ('sent', 'failed') then perform app_private.fail('Unknown status.'); end if;
  update public.alerts set status = p_status, error = left(coalesce(p_error, ''), 500)
   where id = p_id and created_by = v_actor.id and status = 'sending';
  if not found then perform app_private.deny(); end if;
end $$;

-- ---------- sales orders ----------

create or replace function public.create_sales_order(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'billing']);
  v_date date := app_private.parse_date(p ->> 'date', 'Order date');
  line jsonb;
  codes text[] := '{}';
  v_seq integer;
  v_row public.sales_orders;
begin
  if not exists (select 1 from public.customers where code = p ->> 'customerCode') then
    perform app_private.fail('Customer doesn''t exist.');
  end if;
  if v_date > public.manila_today() then perform app_private.fail('The order date can''t be in the future.'); end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') not between 1 and 10 then
    perform app_private.fail('An order needs 1 to 10 materials.');
  end if;
  for line in select * from jsonb_array_elements(p -> 'lines') loop
    perform app_private.material_of_type(line ->> 'materialCode', array['product', 'byproduct', 'blended'], 'a sales order');
    perform app_private.positive(line, 'orderedQty', 'Ordered quantity');
    if app_private.num(line, 'unitPrice', 'Price') < 0 then perform app_private.fail('Prices can''t be negative.'); end if;
    if line ->> 'materialCode' = any (codes) then perform app_private.fail('Each material can appear only once.'); end if;
    codes := codes || (line ->> 'materialCode');
  end loop;
  v_seq := app_private.next_number('salesOrders');
  insert into public.sales_orders (seq, so_number, customer_code, customer_po, date, lines, notes,
                                   created_by, created_by_name, updated_by)
  values (v_seq, 'SO-' || lpad(v_seq::text, 6, '0'), p ->> 'customerCode', left(coalesce(p ->> 'customerPo', ''), 40), v_date,
          p -> 'lines', left(coalesce(p ->> 'notes', ''), 300), v_actor.id, v_actor.display_name, v_actor.id)
  returning * into v_row;
  perform app_private.audit(v_actor, 'salesOrder.create', 'salesOrder', v_row.id::text,
    'Created sales order ' || v_row.so_number || ' for ' || v_row.customer_code
      || case when v_row.customer_po <> '' then ' (P.O. ' || v_row.customer_po || ')' else '' end,
    null, to_jsonb(v_row));
  return jsonb_build_object('id', v_row.id, 'number', v_row.so_number);
end $$;

create or replace function public.set_sales_order_status(p_id uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'billing']);
  v_row public.sales_orders;
begin
  select * into v_row from public.sales_orders where id = p_id for update;
  if not found then perform app_private.fail('Sales order not found.'); end if;
  if v_row.status = 'cancelled' then perform app_private.fail('A cancelled order can''t change.'); end if;
  if p_status not in ('open', 'completed', 'cancelled') then perform app_private.fail('Unknown status.'); end if;
  update public.sales_orders set status = p_status, updated_at = now(), updated_by = v_actor.id where id = p_id;
  perform app_private.audit(v_actor, 'salesOrder.update', 'salesOrder', p_id::text,
    'Sales order ' || v_row.so_number || ': ' || v_row.status || ' → ' || p_status,
    jsonb_build_object('status', v_row.status), jsonb_build_object('status', p_status));
end $$;

-- ---------- invoices ----------

create or replace function public.invoice_balance(p_invoice_id uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select i.total - coalesce((
    select sum((a ->> 'amount')::numeric) from public.payments p, jsonb_array_elements(p.allocations) a
     where p.status = 'posted' and a ->> 'invoiceId' = i.id::text), 0)
  from public.invoices i where i.id = p_invoice_id and public.has_role(array['admin', 'manager', 'billing'])
$$;

create or replace function public.create_invoice(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'billing']);
  v_customer text := p ->> 'customerCode';
  v_date date := app_private.parse_date(p ->> 'date', 'Invoice date');
  v_terms integer;
  v_lines jsonb := p -> 'lines';
  line jsonb;
  v_subtotal numeric := 0;
  v_vat_rate numeric;
  v_vat numeric;
  v_seq integer;
  v_row public.invoices;
  v_haul public.ledger;
begin
  if not exists (select 1 from public.customers where code = v_customer) then perform app_private.fail('Customer doesn''t exist.'); end if;
  if v_date > public.manila_today() then perform app_private.fail('The invoice date can''t be in the future.'); end if;
  v_terms := app_private.num(p, 'termsDays', 'Terms')::integer;
  if v_terms < 0 then perform app_private.fail('Terms can''t be negative.'); end if;
  if jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) not between 1 and 300 then
    perform app_private.fail('An invoice needs 1 to 300 hauls.');
  end if;
  for line in select * from jsonb_array_elements(v_lines) loop
    -- Each line must be a synced, unreversed haul of this customer.
    -- Locked so a reversal can't be approved while it's being invoiced.
    select * into v_haul from public.ledger l where l.id = (line ->> 'haulId')::uuid and l.type = 'hauling'
       and l.customer_code = v_customer for update;
    if not found then
      perform app_private.fail('Q.DR# ' || coalesce(line ->> 'qdrNumber', '?') || ' isn''t a haul of this customer.');
    end if;
    -- The billed quantity is the haul's own quantity; the price can be negotiated but not negative.
    if abs(app_private.num(line, 'quantity', 'Quantity') - (v_haul.entry ->> 'quantity')::numeric) > 0.0005 then
      perform app_private.fail('The quantity for Q.DR# ' || coalesce(v_haul.qdr_number, '?') || ' doesn''t match the haul.');
    end if;
    if app_private.num(line, 'unitPrice', 'Price') < 0 or (line ->> 'unitPrice')::numeric >= 10000000 then
      perform app_private.fail('Check the price for Q.DR# ' || coalesce(v_haul.qdr_number, '?') || '.');
    end if;
    if exists (select 1 from public.ledger where reversed_entry_id = (line ->> 'haulId')::uuid) then
      perform app_private.fail('Q.DR# ' || coalesce(line ->> 'qdrNumber', '?') || ' has been reversed.');
    end if;
    if abs(app_private.num(line, 'amount', 'Amount')
           - round(app_private.num(line, 'quantity', 'Quantity') * app_private.num(line, 'unitPrice', 'Price'), 2)) > 0.005 then
      perform app_private.fail('An amount doesn''t equal quantity × price.');
    end if;
    v_subtotal := v_subtotal + (line ->> 'amount')::numeric;
  end loop;
  -- VAT comes from Company settings, not from the device.
  select case when vat_enabled then vat_rate else 0 end into v_vat_rate from public.company_settings where id = 1;
  if abs(app_private.num(p, 'vatRate', 'VAT rate') - v_vat_rate) > 0.0001 then
    perform app_private.fail('The VAT setting has changed. Reload the page and try again.');
  end if;
  v_vat := round(v_subtotal * v_vat_rate / 100, 2);
  if abs(app_private.num(p, 'subtotal', 'Subtotal') - v_subtotal) > 0.005
     or abs(app_private.num(p, 'total', 'Total') - (v_subtotal + v_vat)) > 0.005 then
    perform app_private.fail('The invoice totals don''t add up.');
  end if;

  v_seq := app_private.next_number('invoices');
  insert into public.invoices (seq, invoice_number, customer_code, customer_name, date, due_date, terms_days, lines,
                               subtotal, vat_rate, vat_amount, total, notes, created_by, created_by_name)
  values (v_seq, 'INV-' || lpad(v_seq::text, 6, '0'), v_customer, (select name from public.customers where code = v_customer),
          v_date, v_date + v_terms, v_terms, v_lines, v_subtotal, v_vat_rate, v_vat, v_subtotal + v_vat,
          left(coalesce(p ->> 'notes', ''), 300), v_actor.id, v_actor.display_name)
  returning * into v_row;
  begin
    insert into public.invoiced_hauls (haul_id, invoice_id, customer_code)
    select (l ->> 'haulId')::uuid, v_row.id, v_customer from jsonb_array_elements(v_lines) l;
  exception when unique_violation then
    perform app_private.fail('One of these hauls is already on another invoice. Choose the customer again.');
  end;
  perform app_private.audit(v_actor, 'invoice.create', 'invoice', v_row.id::text,
    'Issued invoice ' || v_row.invoice_number || ' to ' || v_row.customer_name || ': '
      || jsonb_array_length(v_lines) || ' hauls, total ₱' || to_char(v_row.total, 'FM999,999,999,990.00'),
    null, jsonb_build_object('customerCode', v_customer, 'total', v_row.total, 'hauls', jsonb_array_length(v_lines)));
  return jsonb_build_object('id', v_row.id, 'number', v_row.invoice_number);
end $$;

create or replace function public.void_invoice(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  v_row public.invoices;
begin
  select * into v_row from public.invoices where id = p_id for update;
  if not found then perform app_private.fail('Invoice not found.'); end if;
  if v_row.status <> 'issued' then perform app_private.fail('That invoice is already void.'); end if;
  if trim(coalesce(p_reason, '')) = '' then perform app_private.fail('Give a reason.'); end if;
  if exists (select 1 from public.payments p, jsonb_array_elements(p.allocations) a
              where p.status = 'posted' and a ->> 'invoiceId' = p_id::text) then
    perform app_private.fail('Void the payments applied to this invoice first.');
  end if;
  update public.invoices set status = 'void', voided_by = v_actor.id, voided_by_name = v_actor.display_name,
         voided_at = now(), void_reason = left(trim(p_reason), 300)
   where id = p_id;
  delete from public.invoiced_hauls where invoice_id = p_id;
  perform app_private.audit(v_actor, 'invoice.void', 'invoice', p_id::text,
    'Voided invoice ' || v_row.invoice_number || ': ' || trim(p_reason),
    jsonb_build_object('status', 'issued'), jsonb_build_object('status', 'void', 'reason', trim(p_reason)));
end $$;

-- ---------- payments ----------

-- Checks allocations against this customer's open invoices; returns their total.
create or replace function app_private.check_allocations(p_customer text, p_allocations jsonb) returns numeric
language plpgsql security definer set search_path = public as $$
declare
  a jsonb;
  v_invoice public.invoices;
  v_total numeric := 0;
  ids uuid[] := '{}';
begin
  if jsonb_typeof(coalesce(p_allocations, '[]'::jsonb)) <> 'array' then perform app_private.fail('Bad allocations.'); end if;
  for a in select * from jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) loop
    -- Locked so two payments (or a payment and a void) can't use the same balance at once.
    select * into v_invoice from public.invoices where id = (a ->> 'invoiceId')::uuid for update;
    if not found or v_invoice.customer_code <> p_customer or v_invoice.status <> 'issued' then
      perform app_private.fail('An invoice in the allocation isn''t an open invoice of this customer.');
    end if;
    if v_invoice.id = any (ids) then perform app_private.fail('Each invoice can appear only once.'); end if;
    ids := ids || v_invoice.id;
    if app_private.positive(a, 'amount', 'Applied amount') > public.invoice_balance(v_invoice.id) + 0.005 then
      perform app_private.fail('An applied amount is more than the balance of ' || v_invoice.invoice_number || '.');
    end if;
    v_total := v_total + (a ->> 'amount')::numeric;
  end loop;
  return v_total;
end $$;

create or replace function public.record_payment(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'billing']);
  v_customer text := p ->> 'customerCode';
  v_date date := app_private.parse_date(p ->> 'date', 'Payment date');
  v_amount numeric := app_private.positive(p, 'amount', 'Amount');
  v_applied numeric;
  v_row public.payments;
begin
  if not exists (select 1 from public.customers where code = v_customer) then perform app_private.fail('Customer doesn''t exist.'); end if;
  if v_date > public.manila_today() then perform app_private.fail('The payment date can''t be in the future.'); end if;
  if coalesce(p ->> 'method', '') not in ('cash', 'check', 'bank') then perform app_private.fail('Choose a payment method.'); end if;
  v_applied := app_private.check_allocations(v_customer, p -> 'allocations');
  if v_applied > v_amount + 0.005 then perform app_private.fail('More is applied than the amount received.'); end if;
  insert into public.payments (customer_code, customer_name, date, method, reference, check_date, receipt_number, amount,
                               allocations, unapplied, notes, created_by, created_by_name)
  values (v_customer, (select name from public.customers where code = v_customer), v_date, p ->> 'method',
          left(coalesce(p ->> 'reference', ''), 60), nullif(p ->> 'checkDate', '')::date,
          left(coalesce(p ->> 'receiptNumber', ''), 30), v_amount, coalesce(p -> 'allocations', '[]'::jsonb),
          round(v_amount - v_applied, 2), left(coalesce(p ->> 'notes', ''), 300), v_actor.id, v_actor.display_name)
  returning * into v_row;
  perform app_private.audit(v_actor, 'payment.create', 'payment', v_row.id::text,
    'Payment ₱' || to_char(v_amount, 'FM999,999,999,990.00') || ' from ' || v_row.customer_name
      || case when v_row.receipt_number <> '' then ' (' || v_row.receipt_number || ')' else '' end,
    null, to_jsonb(v_row));
  return v_row.id;
end $$;

create or replace function public.void_payment(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager']);
  v_row public.payments;
begin
  select * into v_row from public.payments where id = p_id for update;
  if not found then perform app_private.fail('Payment not found.'); end if;
  if v_row.status <> 'posted' then perform app_private.fail('That payment is already void.'); end if;
  if trim(coalesce(p_reason, '')) = '' then perform app_private.fail('Give a reason.'); end if;
  update public.payments set status = 'void', voided_by = v_actor.id, voided_by_name = v_actor.display_name,
         voided_at = now(), void_reason = left(trim(p_reason), 300)
   where id = p_id;
  perform app_private.audit(v_actor, 'payment.void', 'payment', p_id::text,
    'Voided payment ₱' || to_char(v_row.amount, 'FM999,999,999,990.00') || ' from ' || v_row.customer_name || ': ' || trim(p_reason),
    jsonb_build_object('status', 'posted'), jsonb_build_object('status', 'void', 'reason', trim(p_reason)));
end $$;

-- Applies (part of) a payment's unapplied amount to more invoices; earlier allocations never change.
create or replace function public.apply_advance(p_payment_id uuid, p_added jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_actor public.profiles := app_private.require_role(array['admin', 'manager', 'billing']);
  v_row public.payments;
  v_total numeric;
  a jsonb;
begin
  select * into v_row from public.payments where id = p_payment_id for update;
  if not found or v_row.status <> 'posted' then perform app_private.fail('Payment not found.'); end if;
  for a in select * from jsonb_array_elements(coalesce(p_added, '[]'::jsonb)) loop
    if exists (select 1 from jsonb_array_elements(v_row.allocations) e where e ->> 'invoiceId' = a ->> 'invoiceId') then
      perform app_private.fail('This payment is already applied to ' || coalesce(a ->> 'invoiceNumber', 'that invoice') || '.');
    end if;
  end loop;
  v_total := app_private.check_allocations(v_row.customer_code, p_added);
  if v_total <= 0 then perform app_private.fail('Apply an amount greater than 0.'); end if;
  if v_total > v_row.unapplied + 0.005 then perform app_private.fail('Only ₱' || v_row.unapplied || ' is unapplied.'); end if;
  update public.payments set allocations = allocations || p_added, unapplied = round(unapplied - v_total, 2)
   where id = p_payment_id;
  perform app_private.audit(v_actor, 'payment.apply', 'payment', p_payment_id::text,
    'Applied ₱' || to_char(v_total, 'FM999,999,999,990.00') || ' of ' || v_row.customer_name || '''s advance',
    jsonb_build_object('unapplied', v_row.unapplied),
    jsonb_build_object('unapplied', round(v_row.unapplied - v_total, 2), 'added', p_added));
end $$;

-- ---------- who may call what ----------

revoke execute on all functions in schema public from public, anon;
revoke execute on all functions in schema app_private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
-- The first-run setup page asks this before anyone has signed in.
grant execute on function public.setup_needed() to anon;

-- Tables and functions added later get no rights until a migration grants them.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
