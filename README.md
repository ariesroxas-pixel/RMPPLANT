# CP Inventory — Crushing Plant Inventory System

Offline-capable web app for one crushing-plant site: deliveries (Boulders, RCA), crusher feed and production,
base course blending by design mix, purchase orders and receiving, production, RS/PO issuance, and the Material Utilization
Reports (F-IM-1.2c / F-IM-1.2d).

The full scope, roles and decisions are in [docs/SCOPE.md](docs/SCOPE.md). Going live: follow
[docs/GO_LIVE.md](docs/GO_LIVE.md). User guides for each role are on the in-app **Help** page.

## Stack

- **Next.js 16 + React 19 + TypeScript**, exported as static files (`output: "export"`)
- **Tailwind CSS 4**
- **Supabase** (Free plan): Postgres with row-level security, Auth (email + password), Realtime. All writes go
  through database functions (`supabase/migrations/`), which check roles, validate and write the audit log.
- **Offline:** `public/sw.js` keeps the app itself usable offline; the last loaded data is kept in the browser
  (IndexedDB); field entries go to an offline queue on the computer and sync when the connection returns.
- **Cloudflare Pages** hosts the static files.
- **Vitest** for unit tests and for database security tests against a local Supabase
- **GitHub Actions**: lint, typecheck, tests and build on every push/PR; on `main`, apply new database migrations
  and deploy to Cloudflare Pages

## Requirements

- Node.js 22+
- Docker (for the local Supabase used in development and tests)

## Getting started

```bash
npm install
npm run supabase:start          # local Supabase in Docker; prints the URL and key
cp .env.example .env.local      # paste NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY from above
npm run seed                    # demo users and sample master data
npm run dev                     # app at http://localhost:3000
```

The local Supabase (`supabase/local/`) uses fixed development keys and never touches the real project. Its data
is kept between restarts; `npm run supabase:reset` wipes it and applies all migrations again.

**Demo users:** `npm run seed` creates the five team members (`aries@demo.local`, `erwin@demo.local`,
`carmela@demo.local`, `alberto@demo.local`, `mike@demo.local`), all with the password `ChangeMe123!`. Or run
`npm run supabase:reset` and open `/setup/` to try the first-run setup.

## Master data and Excel import

- **Materials & design mixes**, **Suppliers, haulers & trucks** and **Customers** pages, editable by the roles
  in docs/SCOPE.md §5 and read-only for everyone else. Records are never deleted; set them to inactive instead.
- **Standard costs** are stored in `material_costs`, separate from `materials`, so row-level security can hide
  them from Staff and the Auditor.
- **Design mix recipes** can't change after they're saved; create a new mix code instead.
- **Excel import & export** (Admin, Manager): download a workbook with the current data, edit it, and import it back.
  The whole file is validated first and problems are listed by sheet and row; if there is any problem, nothing is
  saved. Opening balances (Admin only) are imported once per material and can't be edited afterwards.
- Master data changes need a connection (the form stays open if a save fails). Import and export too. The
  whole import is saved in one transaction: all or nothing.
- `npm run seed` also loads **sample** master data (8 materials, a design mix, a supplier, a hauler with 2 trucks,
  a customer). The values are made up for illustration; replace them with the plant's real factors.

## Receiving, production and issuance (v2)

- **Receiving:**
  - **Purchase order entry:** MIC staff encode each PO (PO#, supplier, date, raw materials and cu.m ordered) before
    deliveries arrive. Staff create POs; Admin, Manager and Inventory Controller edit, close, reopen or cancel them
    (a PO with deliveries can be closed, not cancelled). _Add item_ adds a raw material (Admin, Manager).
  - **Receive delivery:** type the PO#. The supplier and the PO's materials with their balances appear. Each supplier
    DR (Q.DR#) adds its cu.m to RMP Plant stock and is taken off the PO balance. The database refuses a delivery
    without an open PO, with another supplier, or for a material not on the PO. Over-delivery is allowed, with a warning.
  - **Purchase order monitoring** (ordered / delivered / balance / %) and the **Receiving log report**, both exportable
    to Excel.
- **Production:**
  - **Hauling (raw materials):** Boulders/RCA hauled to the crusher. Date consumed, number of buckets (operator
    optional). The converted volume (buckets × bucket capacity) is taken out of stock.
  - **Loader bucket form:** the daily output of finished goods. Date produced, operator, number of buckets. The
    converted volume is added to stock. When **Mobile Automation** is turned on in Company settings, the output can be
    entered in tonnes from that system instead (tonnes ÷ unit weight). Waste estimates and blending stay here.
  - **Conversion factors** (bucket capacity, unit weight) of an existing material can be changed by **Admin only**.
    Each entry keeps the factor it used.
  - **Production summary:** per day per finished good (buckets, tonnes, cu.m), with the raw materials hauled; Excel.
- **Issuance (aggregates):**
  - **RS / PO entry:** an RS (Requisition Slip) is for a plant (Batching Plant, Asphalt Plant, Concrete Product
    Solutions); a PO is for a project site. Number, plant/site, date, date needed, requested by, approved by, and
    items (material, description, qty, unit cu.m or ton). Plants and sites are kept in **Requesting plants & sites**.
  - **Withdrawals:** type the RS#/PO#; its items and what's left appear. Partial issue is allowed; the database
    refuses more than what's left. Tons are converted to cu.m by the unit weight. Withdrawals work offline.
  - **Issuance monitoring:** requested vs issued vs remaining, and the withdrawal log; Excel.
- **Dashboard:** stock on hand per material with its reorder point and **critical level** (both set per material),
  raw materials received and hauled per day, and finished goods produced per day (last 14 days).
- **Billing was removed in v2** (sales orders, invoices, payments, customer hauling). Old tables and entries stay in
  the database untouched; old customer-haul entries still count in stock and show in the MUR.

### Common to all field entries

- Entries are **permanent**: they can't be edited or deleted, and corrections are reversing entries (Phase 4). Each
  entry stores the conversion factors it used.
- **Offline:** entries go to a queue on the computer immediately, shown as "Waiting to sync", and are sent
  automatically (at once, when the connection returns, and every 30 seconds). They survive a page reload or
  restart while offline. Each entry has an id made on the computer, so an entry sent twice is saved once.
- **Not saved:** if the database refuses a queued entry (for example its month was closed meanwhile), the entry
  shows "Not saved" with the reason. Re-type it correctly, then **Discard** the refused one.
- **Duplicate Q.DR#:** you're warned before saving (deliveries and hauls share one numbering). If you save anyway,
  both entries are marked "Duplicate Q.DR#".
- The database function `record_entry` checks the role, the entry's fields, material types and that referenced
  records exist. They don't
  require those records to still be active, so an entry typed offline still syncs after a record is deactivated.

## Inventory control (stock, adjustments, closing, MUR)

- **Stock balances:** the last closed month's balances plus every entry since, including entries still waiting to
  sync on this computer. Values at standard cost are shown only to roles that can see costs. The page also lists
  **flags**: negative stock (with the day it first went below zero), duplicate Q.DR#, and entries that synced 24+
  hours after they were typed.
- **Adjustments:**
  - The Inventory Controller, Auditor, Manager or Admin request one, either by entering a counted quantity (the
    app works out the difference from the book balance) or by adding/removing a quantity.
  - **Reversal:** cancels a wrong entry so it can be encoded again correctly.
  - A Manager or Admin approves or rejects each request, never their own. Approval writes the correction to the
    ledger, dated the day of approval. The database writes the ledger entry from the approved request itself, and
    an entry can be reversed only once.
- **Period closing:**
  - Months are closed in order, after they end. Closing saves the month-end balances and **locks the month**:
    entries dated in it are refused, including offline entries that sync later. Sync every computer before closing.
  - Only the most recently closed month can be reopened, by a Manager or Admin.
  - Closing also keeps reports fast, because balances start from the last closing.
- **MUR exports:** Boulders (F-IM-1.2c), RCA (same form) and Aggregates (F-IM-1.2d), for any month.
  - The plant's own templates in `public/templates/` are filled with one row per movement in date order, with a
    running balance (Excel formulas). Rows are added when a month has more movements than the template has rows.
    Long text shrinks to fit, and the report prints one page wide.
  - The F-IM-1.2c title is part of the logo image, so the RCA report adds a "Material: RCA" label under it.
- `npm run seed -- --activity` adds sample opening balances (2026-10-31) and a month of November entries, so you
  can try closing and the reports.

## Company settings

- **Company settings** (Admin): name, address, TIN, site location (printed on the MUR), and whether **Mobile
  Automation** is available for the loader bucket form.

## Alerts and reports

- **Today's alerts** on the dashboard (Admin, Manager, Inventory Controller): negative stock, low stock (at or below
  the reorder point), duplicate Q.DR#, late syncs, and adjustments waiting for approval.
- **Daily email digest** through EmailJS (free plan, about 200 emails/month; no server code needed). Set it up in
  Company settings → Email alerts: Service ID, Template ID, Public Key, recipients and the earliest hour to send.
  - The EmailJS template must use `{{to_email}}`, `{{subject}}` and `{{message}}`.
  - The first inventory lead to open the dashboard after that hour sends the day's digest, and only when there is
    something to report. The alert id `digest-YYYY-MM-DD` makes sure only one digest is sent per day; results (sent/failed
    with the reason) are listed in the settings.
  - The EmailJS public key is meant to be used in browsers and isn't a secret. In EmailJS, restrict it to the app's
    domain (Account → Security).
- **Reports** for any date range, each downloadable to Excel:
  - **Crusher yield:** production ÷ feed, with waste estimates shown separately.
  - **Blending:** base course produced per design mix, and the inputs used.
  - **Hauling:** by customer, hauler, truck or material, with weighbridge vs truck-volume variance.
  - **Movement history:** a stock card per material, with opening balance and running balance.
  - **Fast / slow movers:** outflow per day and days of cover.
- **Advance payments:** an unapplied payment amount can later be applied to invoices with **Apply advance**
  (existing allocations can't be changed).

## Users, roles and sign-in

- **First run:** on a new Supabase project, list your email in `app_private.setup_emails` (see docs/GO_LIVE.md §4b), then open `/setup/` and create the first Admin. The page closes for good
  once an Admin exists.
- **Adding people:** Admins add users in **Users** with a temporary password. Each person must set their own password
  at first sign-in. "Reset password" sends Supabase's password reset email, which opens `/reset-password/`.
- **Roles** are stored on each user's record (`profiles.roles`) and enforced by the database (row-level security
  and the database functions). The same mapping, used by the UI, is in `src/lib/roles.ts`; change both together.
- **Deactivating** a user takes effect immediately, even in an open session. Users are never deleted, so their history
  stays readable.
- **Audit log:** every change is audited by the database function that makes it, in the same transaction. Nobody
  can edit or delete audit entries, and tables can't be written directly, even by an Admin.
- **Known limits (no server code):** an Admin can't delete a login or change its email; deactivate the user
  instead. Because Admins create logins through the public sign-up, sign-ups must stay enabled in Supabase; a
  login without a user record created by an Admin can't read or write anything.

## Scripts

| Command                  | What it does                                                          |
| ------------------------ | --------------------------------------------------------------------- |
| `npm run dev`            | Development server                                                    |
| `npm run build`          | Static build into `out/`, then writes the offline precache list       |
| `npm run lint`           | ESLint                                                                |
| `npm run typecheck`      | TypeScript check                                                      |
| `npm run format`         | Format with Prettier (`format:check` only checks)                     |
| `npm test`               | Unit tests                                                            |
| `npm run supabase:start` | Start the local Supabase and apply new migrations                     |
| `npm run supabase:reset` | Wipe the local database and apply all migrations                      |
| `npm run supabase:stop`  | Stop the local Supabase (data is kept)                                |
| `npm run test:db`        | Database security tests (needs the local Supabase running)            |
| `npm run seed`           | Demo users and sample data (`-- --activity` adds a sample month)      |
| `npm run preview`        | Build, then serve `out/` at http://localhost:5000 (tests offline/PWA) |
| `npm run check`          | Everything CI runs                                                    |

The service worker is registered only in production builds. To test offline behaviour, use `npm run preview`,
open http://localhost:5000, reload once, then switch the browser to offline.

## Project layout

```
docs/SCOPE.md            Approved scope, roles, data model, phase plan
docs/GO_LIVE.md          Go-live checklist (Supabase, Cloudflare Pages, accounts, parallel run)
supabase/migrations/     Database: tables, row-level security, database functions (applied in order)
supabase/local/          Local Supabase for development and tests (Docker)
src/app/(public)/        Sign-in, first-run setup, password reset
src/app/(app)/           Signed-in pages; layout.tsx is the sign-in gate and app shell
src/components/          Shared UI (AuthProvider, ui.tsx, …)
src/lib/supabase.ts      Supabase client
src/lib/data/            Live queries (realtime + offline copy), offline queue for field entries
src/lib/roles.ts         Roles and permissions (mirrors the database)
src/lib/users.ts         User management
src/lib/navigation.ts    Menu, filtered by permission
src/lib/master/          Master data: schemas (validation), data access, Excel import plan/commit, Excel I/O
src/lib/ledger/          Stock ledger: entry validation and calculations (entries.ts), reading and saving (data.ts)
src/lib/inventory/       Balances, flags, period closing, MUR building (mur.ts) and template filling (murExcel.ts)
src/lib/billing/         Pricing, invoices, payments, aging, SOA (billing.ts), data access, Excel exports
src/lib/reports/         Report calculations and the daily digest text
src/lib/alerts/          EmailJS alerts and alert settings
src/lib/units.ts         Buckets / cu.m / tons conversions and the hauling quantity rule
public/templates/        The plant's MUR Excel templates (F-IM-1.2c, F-IM-1.2d)
public/_headers          Cloudflare Pages caching headers
public/sw.js             Offline service worker
scripts/build-sw.mjs     Post-build precache list generator
scripts/local-supabase.mjs  Start/reset/stop the local Supabase
scripts/seed-local.mjs   Demo users and sample data for the local Supabase
tests/db/                Database security tests
.github/workflows/ci.yml CI and deploy
```

## Connect Supabase and Cloudflare Pages (one-time)

Step by step in [docs/GO_LIVE.md](docs/GO_LIVE.md). In short, in GitHub → **Settings → Secrets and variables →
Actions**:

- **Variables:** `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CLOUDFLARE_PAGES_PROJECT`
- **Secrets:** `SUPABASE_DB_URL` (the database connection string, with password), `CLOUDFLARE_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID`

The deploy job runs on `main` only when `SUPABASE_URL` is set: it applies new migrations, builds, and deploys.

## Working rules

- Ledger entries, invoices, payments and audit records are never edited or deleted; corrections are new entries.
- Database changes are new migration files (never edit an applied one), with tests in `tests/db/`.
- Run `npm run check` before pushing.
