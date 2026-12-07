# CP Inventory — Crushing Plant Inventory System

Offline-capable web app for one crushing-plant site: deliveries (Boulders, RCA), crusher feed and production,
base course blending by design mix, hauling, sales orders, invoices and payments, and the Material Utilization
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

## Field entry (deliveries, hauling, loader bucket forms)

- **Deliveries:** Boulders/RCA received, one entry per Q.DR#.
- **Hauling:**
  - The truck comes from the master list, which also sets the hauler.
  - The quantity is the truck body volume, or weighbridge tons ÷ unit weight when a weight is entered. The variance
    against the truck volume is kept.
- **Loader bucket forms:**
  - Crusher feed and production are entered as buckets; the app converts them to cu.m and tons.
  - Waste is an estimate in cu.m, marked as estimated.
  - Blending: the base course produced is taken from the components by the design mix %. The inputs always add up
    exactly to the output.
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

## Sales and billing (Admin, Manager, Billing/Accounting)

- **Sales orders** (SO-000001…): customer, P.O.#, materials with ordered quantity and agreed price. Checkers can link
  a haul to an open order of that customer; the hauling screen shows the quantity left and warns about
  over-delivery. Orders can be completed, cancelled or reopened.
- **Invoices** (INV-000001…): choose a customer and their synced, not-reversed, not-yet-invoiced hauls are listed.
  The price comes from the sales order, else the customer's special price, else the standard selling price. VAT is
  added when it's enabled in Company settings. Each haul can be on only one invoice
  (`invoiced_hauls`, keyed by the haul). Invoices are never edited; a Manager/Admin can void one (with a reason) when no
  payments are applied to it, which frees its hauls. Use **View / print** for a printable invoice.
- **Numbering:** the database gives invoice and sales-order numbers from `counters` inside the same transaction,
  with a row lock, so there are no gaps or duplicates even with two people at once.
- **Payments:** cash, check (number and date) or bank transfer, with your AR/OR receipt number. A payment is applied
  to the oldest-due invoices first; you can change the split, and any excess is kept as unapplied. A Manager or Admin
  can void a payment (for example a bounced check).
- **Receivables & SOA:** AR aging (current / 1–30 / 31–60 / 61–90 / over 90 days past due) and a Statement of
  Account with running balance. Both can be downloaded to Excel; the SOA can also be printed.
- **Company settings** (Admin): name, address, TIN, site location (printed on the MUR), VAT on/off and rate, and the
  invoice footer.
- Billing needs an internet connection; field entry keeps working offline.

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
