-- Fixes from the December 2026 audit:
--   * Automatic numbers (LBB/LBA/WS/ADJ) come from a counter row instead of a sequence, so an
--     entry that is refused (or a retry, or the check run when an edit is submitted) no longer
--     uses up a number, and a number typed by hand waits for one being handed out.
--   * A delivery must say how it was measured (LxWxH or weighbridge).
--   * Entries of one LBA form saved at the same moment share one LBA#.
--   * Entries typed offline with a material code that was changed since are saved under the
--     new code.
--   * An approved edit reverses the original on the original's date (when that month is still
--     open), so the month of the entry shows only the corrected figure.

-- ---------- series ----------

create table app_private.series_counters (
  kind text primary key check (kind in ('LBB', 'LBA', 'WS', 'ADJ')),
  last bigint not null default 0
);
insert into app_private.series_counters (kind, last)
select k, coalesce((select last_value from app_private.series_lbb where is_called and k = 'LBB'), 0)
        + coalesce((select last_value from app_private.series_lba where is_called and k = 'LBA'), 0)
        + coalesce((select last_value from app_private.series_ws where is_called and k = 'WS'), 0)
        + coalesce((select last_value from app_private.series_adj where is_called and k = 'ADJ'), 0)
  from unnest(array['LBB', 'LBA', 'WS', 'ADJ']) k;

-- Next number of a series, e.g. LBB-000001. Skips numbers already typed by hand. The counter
-- row stays locked until the transaction ends, and a rollback gives the number back.
create or replace function app_private.next_series(p_kind text) returns text
language plpgsql security definer set search_path = public as $$
declare
  v text;
  n bigint;
begin
  loop
    update app_private.series_counters set last = last + 1 where kind = p_kind returning last into n;
    if n is null then perform app_private.fail('Unknown series ' || coalesce(p_kind, '?') || '.'); end if;
    v := p_kind || '-' || lpad(n::text, 6, '0');
    exit when not exists (
      select 1 from public.ledger
       where (p_kind = 'LBB' and type = 'feed' and entry ->> 'formNumber' = v)
          or (p_kind = 'LBA' and type = 'production' and entry ->> 'formNumber' = v)
          or (p_kind = 'WS' and type = 'issuance' and entry ->> 'slipNumber' = v))
      and not exists (select 1 from public.adjustment_requests where number = v);
  end loop;
  return v;
end $$;

drop sequence app_private.series_lbb, app_private.series_lba, app_private.series_ws, app_private.series_adj;

create index ledger_form_number on public.ledger (type, (entry ->> 'formNumber')) where entry ? 'formNumber';
create index ledger_slip_number on public.ledger ((entry ->> 'slipNumber')) where type = 'issuance';
create index ledger_form_group on public.ledger ((entry ->> 'formGroup')) where entry ? 'formGroup';

-- ---------- record_entry ----------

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

  -- Automatic LBB# / LBA#: every entry of one form (same formGroup) shares the number.
  if v_type in ('feed', 'production') and p_entry ? 'hours' then
    v_typed := trim(coalesce(p_entry ->> 'formNumber', ''));
    if v_typed = '' then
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

-- ---------- edits: reverse on the original's date ----------

create or replace function app_private.apply_correction(
  v_actor public.profiles, p_ids uuid[], p_new jsonb, p_request uuid, p_note text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.manila_today();
  v_last_closed text;
  v_date date;
  v_row public.ledger;
  v_reversals uuid[] := '{}';
  v_created uuid[] := '{}';
  v_id uuid;
  v_new jsonb;
  v_first public.ledger;
begin
  perform app_private.require_period_open(v_today);
  select max(month) into v_last_closed from public.periods where status = 'closed';
  for v_row in select * from app_private.correctable_entries(p_ids, p_request) loop
    if v_first.id is null then v_first := v_row; end if;
    perform 1 from public.ledger where id = v_row.id for update;
    -- A void shows on the day it was approved. An edit takes the original out on its own date
    -- (when that month is open), so the month shows only the corrected figure.
    v_date := case when p_new is not null and (v_last_closed is null or to_char(v_row.date, 'YYYY-MM') > v_last_closed)
                   then v_row.date else v_today end;
    v_id := gen_random_uuid();
    insert into public.ledger (id, type, date, entry, reversed_entry_id, created_by, created_by_name, client_created_at)
    values (v_id, 'reversal', v_date,
            jsonb_build_object('type', 'reversal', 'date', v_date, 'reversedEntryId', v_row.id, 'reversedType', v_row.type,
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

revoke execute on all functions in schema app_private from public, anon, authenticated;
grant execute on all functions in schema public to authenticated;
