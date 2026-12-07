-- CP Inventory: tables, constraints, indexes and read permissions (row-level security).
-- Writes never go to tables directly: every change goes through a SECURITY DEFINER function
-- (next migration) that checks the role, validates the data and writes the audit entry in the
-- same transaction. See docs/SCOPE.md §5–6.

-- ---------- helpers ----------

create or replace function public.manila_today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Manila')::date $$;

-- ---------- users ----------

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 80),
  email text not null check (char_length(email) between 3 and 120),
  position text not null default '' check (char_length(position) <= 80),
  roles text[] not null check (
    cardinality(roles) between 1 and 6
    and roles <@ array['admin', 'manager', 'inventoryController', 'billing', 'staff', 'auditor']
  ),
  active boolean not null default true,
  must_change_password boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- The signed-in, active user's roles (empty when signed out or deactivated).
create or replace function public.my_roles() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce((select roles from public.profiles where id = auth.uid() and active), '{}'::text[])
$$;

create or replace function public.has_role(wanted text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select public.my_roles() && wanted
$$;

create or replace function public.is_active_user() returns boolean
language sql stable security definer set search_path = public as $$
  select cardinality(public.my_roles()) > 0
$$;

-- ---------- audit log ----------

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  action text not null check (char_length(action) between 1 and 60),
  entity_type text not null check (char_length(entity_type) between 1 and 40),
  entity_id text not null check (char_length(entity_id) between 1 and 200),
  summary text not null default '' check (char_length(summary) <= 500),
  before jsonb,
  after jsonb,
  user_id uuid,
  user_name text not null default '',
  at timestamptz not null default now()
);
create index audit_logs_at on public.audit_logs (at desc);

-- ---------- master data ----------

create table public.materials (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 100),
  type text not null check (type in ('raw', 'product', 'byproduct', 'blended')),
  mur_report text not null check (mur_report in ('boulders', 'rca', 'aggregates', 'none')),
  bucket_capacity numeric not null check (bucket_capacity > 0),
  unit_weight numeric not null check (unit_weight > 0),
  selling_price numeric not null default 0 check (selling_price >= 0),
  reorder_point numeric not null default 0 check (reorder_point >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- Kept apart so Staff and the Auditor can't read costs.
create table public.material_costs (
  code text primary key references public.materials (code),
  standard_cost numeric not null check (standard_cost >= 0),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.design_mixes (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 100),
  output_material text not null references public.materials (code),
  components jsonb not null check (
    jsonb_typeof(components) = 'array' and jsonb_array_length(components) between 1 and 6
  ),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.suppliers (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 100),
  contact_person text not null default '' check (char_length(contact_person) <= 100),
  phone text not null default '' check (char_length(phone) <= 40),
  address text not null default '' check (char_length(address) <= 200),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.haulers (like public.suppliers including all);

create table public.operators (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 100),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.trucks (
  id text primary key,
  plate_number text not null check (char_length(plate_number) between 2 and 20),
  hauler_code text not null references public.haulers (code),
  body_volume numeric not null check (body_volume > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (id = regexp_replace(plate_number, '[^A-Z0-9]', '', 'g'))
);

create table public.customers (
  code text primary key check (code ~ '^[A-Z0-9][A-Z0-9._-]{0,29}$'),
  name text not null check (char_length(name) between 1 and 100),
  contact_person text not null default '' check (char_length(contact_person) <= 100),
  phone text not null default '' check (char_length(phone) <= 40),
  address text not null default '' check (char_length(address) <= 200),
  tin text not null default '' check (char_length(tin) <= 30),
  credit_terms_days integer not null default 0 check (credit_terms_days between 0 and 365),
  prices jsonb not null default '{}'::jsonb check (jsonb_typeof(prices) = 'object'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid
);

-- ---------- stock ledger ----------
-- Permanent entries: no updates or deletes. `entry` holds the full entry as the app defines it
-- (src/lib/ledger/entries.ts); a few fields are copied to columns for indexes and constraints.

create table public.ledger (
  id uuid primary key,
  type text not null check (
    type in ('opening', 'delivery', 'hauling', 'feed', 'production', 'waste', 'blending', 'adjustment', 'reversal')
  ),
  date date not null,
  entry jsonb not null,
  material_code text references public.materials (code),
  qdr_number text,
  customer_code text references public.customers (code),
  sales_order_id uuid,
  request_id uuid unique,
  reversed_entry_id uuid unique references public.ledger (id),
  created_by uuid,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  client_created_at timestamptz
);
create index ledger_date on public.ledger (date, created_at);
create index ledger_type_date on public.ledger (type, date desc, created_at desc);
create index ledger_qdr on public.ledger (qdr_number) where qdr_number is not null;
create index ledger_customer on public.ledger (customer_code, type, date) where customer_code is not null;
create index ledger_sales_order on public.ledger (sales_order_id) where sales_order_id is not null;
-- One opening balance per material.
create unique index ledger_one_opening on public.ledger (material_code) where type = 'opening';

-- ---------- adjustments and periods ----------

create table public.adjustment_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('adjustment', 'reversal')),
  mode text not null check (mode in ('change', 'count', 'reversal')),
  material_code text references public.materials (code),
  quantity numeric not null default 0,
  counted_quantity numeric,
  book_quantity numeric,
  reason text not null check (
    reason in ('survey', 'spillage', 'damage', 'measurement', 'waste-trueup', 'entry-error', 'other')
  ),
  notes text not null default '' check (char_length(notes) <= 300),
  entry_id uuid references public.ledger (id),
  entry_type text not null default '',
  entry_summary text not null default '' check (char_length(entry_summary) <= 300),
  lines jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by uuid not null,
  requested_by_name text not null,
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_by_name text,
  decided_at timestamptz,
  decision_note text not null default '' check (char_length(decision_note) <= 300),
  ledger_entry_id uuid references public.ledger (id)
);
create index adjustment_requests_requested_at on public.adjustment_requests (requested_at desc);

create table public.periods (
  month text primary key check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  status text not null check (status in ('open', 'closed')),
  balances jsonb not null default '{}'::jsonb,
  entry_count integer not null default 0,
  closed_by uuid,
  closed_by_name text not null default '',
  closed_at timestamptz,
  reopened_by uuid,
  reopened_by_name text,
  reopened_at timestamptz
);

-- ---------- settings and alerts ----------

create table public.company_settings (
  id integer primary key default 1 check (id = 1),
  company_name text not null default '' check (char_length(company_name) <= 120),
  address text not null default '' check (char_length(address) <= 200),
  tin text not null default '' check (char_length(tin) <= 30),
  phone text not null default '' check (char_length(phone) <= 40),
  email text not null default '' check (char_length(email) <= 120),
  site_location text not null default '' check (char_length(site_location) <= 120),
  vat_enabled boolean not null default false,
  vat_rate numeric not null default 12 check (vat_rate between 0 and 100),
  invoice_footer text not null default '' check (char_length(invoice_footer) <= 300),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.alert_settings (
  id integer primary key default 1 check (id = 1),
  enabled boolean not null default false,
  service_id text not null default '' check (char_length(service_id) <= 60),
  template_id text not null default '' check (char_length(template_id) <= 60),
  public_key text not null default '' check (char_length(public_key) <= 80),
  recipients text not null default '' check (char_length(recipients) <= 500),
  send_after_hour integer not null default 7 check (send_after_hour between 0 and 23),
  updated_at timestamptz not null default now(),
  updated_by uuid
);

create table public.alerts (
  id text primary key check (id ~ '^(digest|test)-[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$'),
  kind text not null check (kind in ('digest', 'test')),
  date date not null,
  subject text not null default '',
  message text not null default '' check (char_length(message) <= 5000),
  recipients text not null default '',
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
  error text not null default '' check (char_length(error) <= 500),
  created_by uuid not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);

-- ---------- sales and billing ----------

create table public.counters (
  name text primary key check (name in ('salesOrders', 'invoices')),
  next integer not null check (next >= 1)
);

create table public.sales_orders (
  id uuid primary key default gen_random_uuid(),
  seq integer not null unique,
  so_number text not null unique,
  customer_code text not null references public.customers (code),
  customer_po text not null default '' check (char_length(customer_po) <= 40),
  date date not null,
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 10),
  status text not null default 'open' check (status in ('open', 'completed', 'cancelled')),
  notes text not null default '' check (char_length(notes) <= 300),
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid
);
alter table public.ledger
  add constraint ledger_sales_order_fk foreign key (sales_order_id) references public.sales_orders (id);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  seq integer not null unique,
  invoice_number text not null unique,
  customer_code text not null references public.customers (code),
  customer_name text not null,
  date date not null,
  due_date date not null check (due_date >= date),
  terms_days integer not null check (terms_days >= 0),
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 300),
  subtotal numeric not null check (subtotal >= 0),
  vat_rate numeric not null default 0,
  vat_amount numeric not null default 0 check (vat_amount >= 0),
  total numeric not null check (total >= 0),
  status text not null default 'issued' check (status in ('issued', 'void')),
  notes text not null default '' check (char_length(notes) <= 300),
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text not null default '',
  voided_by uuid,
  voided_by_name text,
  voided_at timestamptz,
  void_reason text not null default ''
);

-- A haul can be on only one (non-void) invoice.
create table public.invoiced_hauls (
  haul_id uuid primary key references public.ledger (id),
  invoice_id uuid not null references public.invoices (id),
  customer_code text not null
);
create index invoiced_hauls_customer on public.invoiced_hauls (customer_code);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  customer_code text not null references public.customers (code),
  customer_name text not null,
  date date not null,
  method text not null check (method in ('cash', 'check', 'bank')),
  reference text not null default '' check (char_length(reference) <= 60),
  check_date date,
  receipt_number text not null default '' check (char_length(receipt_number) <= 30),
  amount numeric not null check (amount > 0),
  allocations jsonb not null default '[]'::jsonb check (jsonb_typeof(allocations) = 'array'),
  unapplied numeric not null default 0 check (unapplied >= 0),
  notes text not null default '' check (char_length(notes) <= 300),
  status text not null default 'posted' check (status in ('posted', 'void')),
  created_at timestamptz not null default now(),
  created_by uuid,
  created_by_name text not null default '',
  voided_by uuid,
  voided_by_name text,
  voided_at timestamptz,
  void_reason text not null default '',
  check (unapplied <= amount)
);
create index payments_customer on public.payments (customer_code, date);

-- ---------- read permissions (row-level security) ----------

do $$
declare t text;
begin
  foreach t in array array[
    'profiles', 'audit_logs', 'materials', 'material_costs', 'design_mixes', 'suppliers', 'haulers', 'operators',
    'trucks', 'customers', 'ledger', 'adjustment_requests', 'periods', 'company_settings', 'alert_settings',
    'alerts', 'counters', 'sales_orders', 'invoices', 'invoiced_hauls', 'payments'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    -- No direct writes from the app: only the functions in the next migration change data.
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;

-- Everyone may read their own profile (to learn their roles or that they are deactivated);
-- active users may read all profiles.
create policy profiles_read on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_active_user());

create policy audit_read on public.audit_logs for select to authenticated
  using (public.has_role(array['admin', 'manager', 'auditor']));

-- Shared reference data and the ledger: every active user.
create policy materials_read on public.materials for select to authenticated using (public.is_active_user());
create policy mixes_read on public.design_mixes for select to authenticated using (public.is_active_user());
create policy suppliers_read on public.suppliers for select to authenticated using (public.is_active_user());
create policy haulers_read on public.haulers for select to authenticated using (public.is_active_user());
create policy operators_read on public.operators for select to authenticated using (public.is_active_user());
create policy trucks_read on public.trucks for select to authenticated using (public.is_active_user());
create policy customers_read on public.customers for select to authenticated using (public.is_active_user());
create policy ledger_read on public.ledger for select to authenticated using (public.is_active_user());
create policy periods_read on public.periods for select to authenticated using (public.is_active_user());
create policy sales_orders_read on public.sales_orders for select to authenticated using (public.is_active_user());
create policy company_settings_read on public.company_settings for select to authenticated using (public.is_active_user());

-- Costs: Admin, Manager, Inventory Controller only.
create policy costs_read on public.material_costs for select to authenticated
  using (public.has_role(array['admin', 'manager', 'inventoryController']));

create policy requests_read on public.adjustment_requests for select to authenticated
  using (public.has_role(array['admin', 'manager', 'inventoryController', 'auditor']));

-- Billing data: Admin, Manager, Billing/Accounting.
create policy invoices_read on public.invoices for select to authenticated
  using (public.has_role(array['admin', 'manager', 'billing']));
create policy invoiced_hauls_read on public.invoiced_hauls for select to authenticated
  using (public.has_role(array['admin', 'manager', 'billing']));
create policy payments_read on public.payments for select to authenticated
  using (public.has_role(array['admin', 'manager', 'billing']));
create policy counters_read on public.counters for select to authenticated
  using (public.has_role(array['admin', 'manager', 'billing']));

-- Alerts: inventory leads.
create policy alert_settings_read on public.alert_settings for select to authenticated
  using (public.has_role(array['admin', 'manager', 'inventoryController']));
create policy alerts_read on public.alerts for select to authenticated
  using (public.has_role(array['admin', 'manager', 'inventoryController']));

insert into public.company_settings (id) values (1);
insert into public.alert_settings (id) values (1);

-- Live updates for the app (row-level security applies to these too).
alter publication supabase_realtime add table
  public.profiles, public.materials, public.material_costs, public.design_mixes, public.suppliers, public.haulers,
  public.operators, public.trucks, public.customers, public.ledger, public.periods, public.adjustment_requests,
  public.sales_orders, public.invoices, public.payments, public.company_settings, public.alert_settings,
  public.alerts;
