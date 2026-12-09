# Go-live checklist (Phase 7)

Tick each step. Who does it is in brackets. The steps marked **[developer]** can be done by you or your
subordinate on any computer with Node.js 22 (and Docker, to run the tests locally).

The app runs on **Supabase** (database and sign-in, Free plan) and **Cloudflare Pages** (the website, free).

---

## 1. Put the code on GitHub [developer]

1. Use the private repository (`aries-roxas/crushing-plant-inventory`). To start from the backup file instead:
   ```bash
   git clone inventory-system-backup.bundle inventory-system
   cd inventory-system
   git remote set-url origin https://github.com/<owner>/<repo>.git
   git push -u origin main
   ```
2. Check that the **CI / Deploy** workflow runs green under the repository's **Actions** tab. It runs lint, unit
   tests, the database security tests (on a temporary local Supabase) and the build. The deploy job is skipped
   until step 4.

## 2. Create the Supabase project [Aries or developer]

1. Go to <https://supabase.com/dashboard> → **New project**. Name it (for example `cp-inventory`), choose region
   **Southeast Asia (Singapore)**, plan **Free**, and a strong **database password**. Keep the password in a safe
   place; you can't see it again (you can reset it).
2. **Authentication → Sign In / Providers → Email:** keep Email enabled, turn **"Confirm email" off**, keep
   **"Allow new users to sign up" on**. (Admins create each login with a temporary password from the app. A login
   without a user record from an Admin can't see or change anything.)
3. **Authentication → URL Configuration:** set **Site URL** to the app's address from step 3 (for example
   `https://cp-inventory.pages.dev`), and add `https://cp-inventory.pages.dev/reset-password/` under
   **Redirect URLs**. Do this after step 3 if you don't know the address yet.
4. **Project Settings → API** (or the **Connect** button): copy the **Project URL** and the **anon / publishable
   key**. They identify the project and aren't secret.
5. **Connect → Connection string → Session pooler**: copy the URI and put your database password in it. This one
   **is secret**.
6. **Authentication → Sign In / Providers → Email:** turn on **"Secure password change"** if it's offered.
7. **Project Settings → Data API:** leave **Max rows** at 1000 or higher (the app reads lists 1000 rows at a time).

## 3. Create the Cloudflare Pages project [developer]

1. Sign up or sign in at <https://dash.cloudflare.com>.
2. **Workers & Pages → Create → Pages → Upload assets** (Direct Upload). Name the project `cp-inventory`; upload
   any small file the first time (the real site comes from GitHub in step 4). The address is
   `https://cp-inventory.pages.dev`.
3. **My Profile → API Tokens → Create Token → Custom token** with the permission **Account → Cloudflare Pages →
   Edit**. Copy the token. Copy your **Account ID** from the Workers & Pages overview page.

## 4. Connect GitHub and deploy [developer]

In GitHub → the repository → **Settings → Secrets and variables → Actions**:

| Kind | Name | Value |
|---|---|---|
| Variable | `SUPABASE_URL` | Project URL from step 2.4 |
| Variable | `SUPABASE_ANON_KEY` | anon / publishable key from step 2.4 |
| Variable | `CLOUDFLARE_PAGES_PROJECT` | `cp-inventory` |
| Secret | `SUPABASE_DB_URL` | Session pooler connection string from step 2.5 |
| Secret | `CLOUDFLARE_API_TOKEN` | token from step 3.3 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | account ID from step 3.3 |

Then re-run the workflow (Actions → CI / Deploy → Re-run) or push to `main`. The deploy job:

1. applies the database migrations (`supabase/migrations/`) to the Supabase project,
2. builds the app with your project URL and key,
3. uploads it to Cloudflare Pages.

**Check after deploying:**

- `https://cp-inventory.pages.dev` shows the sign-in page, with **no red "local TEST database" banner**. If the
  banner appears, the build used the local database address; check `SUPABASE_URL`.
- Supabase → **Table Editor** lists the tables (profiles, materials, ledger, …).

## 4b. Accounts [Aries]

1. First allow your email to run setup (without this, anyone who found the address could make themselves
   Admin first). In Supabase, open **SQL Editor** and run, with your own email address:

   ```sql
   insert into app_private.setup_emails (email) values ('your.email@example.com');
   ```

   Then open `https://cp-inventory.pages.dev/setup/` and create **your** account (Aries Roxas, Inventory Management
   Head). Tick Manager and Billing / Accounting. This page works only once.
2. **Users → Add user** for each person, with a temporary password (each must change it at first sign-in):

   | Name | Roles |
   |---|---|
   | Erwin Escauriaga | Admin, Inventory Controller, Billing / Accounting |
   | Carmela Agustin | Staff |
   | Alberto Dela Cruz | Staff |
   | Mike Renzel Lopez | Auditor |

3. Each person signs in once on **their own computer while online**, sets their password, and installs the app (the
   install icon in Chrome or Edge's address bar).

## 5. Company settings [Aries]

- **Company settings:** company name, address, TIN, phone, and the site location printed on the MUR. Tick
  **Mobile Automation is available** only once that system's tonnes can be used for the loader bucket form.
- **Requesting plants & sites:** Batching Plant, Asphalt Plant and Concrete Product Solutions are already there (they
  use RS). Add each project site (they use PO).
- **Materials:** set each material's reorder point and **critical level** (dashboard alerts). Only Admin can change
  the conversion factors later.
- **Email alerts (optional):** follow the steps on that page (EmailJS free account), save, and click **Send test
  email**. In EmailJS → Account → Security, allow only `cp-inventory.pages.dev`.

## 6. Master data [Erwin / Aries]

1. **Master data → Excel import & export → Download the starter workbook.** It lists the eight materials:
   Boulders, RCA, G1, ¾", ⅜", S1 Sand, Waste, Base Course.
2. Fill in the yellow cells: **bucket capacity, unit weight, standard cost, selling price and reorder point** for
   each material.
3. Fill in the other sheets: **Design Mixes** (one row per component; percentages must total 100), **Suppliers**,
   **Haulers**, **Trucks** (plate # and body volume), **Operators**, **Customers** (credit terms) and **Customer
   Prices** (special prices only).
4. Leave **Opening Balances** for step 7. Import the file. Any problem is listed by sheet and row, and nothing is
   saved until the whole file is correct.
5. Check the Materials, Suppliers/trucks/operators and Customers pages.

## 7. Opening balances: the cut-off [Erwin, Mike, Aries]

Pick a cut-off at the end of a day, ideally a **month-end** such as 31 December, so the first month in the app is a
full month.

1. On the cut-off day, after the last truck: **stockpile survey** of every material, Waste included.
2. Put the surveyed quantities on the **Opening Balances** sheet with the cut-off date (for example `2026-12-31`).
   Import it (Admin only; once per material, and it can't be edited afterwards).
3. **Stock balances** must now show the surveyed figures.
4. From the next morning, Carmela and Alberto encode **every** slip in the app: a PO and a delivery against it, hauling
   to the crusher, a loader bucket form, an RS and a withdrawal.

## 8. Parallel run: the first month [everyone]

Keep the Excel MURs going for the first month, as before.

- **Every week** (Erwin): download the month's MURs from **Period closing & MUR** (drafts while the month is open)
  and compare each material's totals and ending balance with the Excel MUR. Investigate any difference: usually a
  missing or duplicate slip, or a wrong bucket count or factor.
- **Mike:** spot-check slips against **Reports → Movement history**, the **Receiving log report** and the
  **Issuance monitoring** withdrawal log.
- **POs and RS:** check **PO monitoring** balances against the suppliers' records, and RS/PO balances against the
  plants' and sites' records.

## 9. First month-end close [Erwin, Aries]

1. All computers online; nothing "Waiting to sync" or "Not saved" (Dashboard → System status on each computer).
2. Month-end survey → survey adjustments → Aries approves them.
3. **Period closing & MUR → Close month.** Download and file the three MURs.
4. Compare with the Excel MUR one last time.

**Sign-off criteria** (Aries): every material's ending balance matches the Excel MUR, or each difference is
explained; PO and RS balances match; Carmela, Alberto and Mike are comfortable. Then stop the Excel MURs.

## 10. Training [Aries / Erwin]

The **Help** page in the app has a short guide for each role (printable):

- Carmela and Alberto: deliveries, hauling, loader bucket forms, what to do about duplicates and mistakes,
  working offline (about 1 hour, hands-on with real slips).
- Erwin: daily checks, reversals, month-end close, MURs.
- Mike: survey adjustments, audit log, reports.
- Aries and Erwin: PO and RS follow-up (close fully delivered / issued ones), conversion factors, critical levels.

## 11. Keeping it running

- **Backups:** the Free plan has no backups you can download. Each month-end, download and keep the three MURs,
  the master-data workbook (Excel import & export → Download workbook), the AR aging and the reports you need. For
  a full copy of the database, a developer can run
  `npx supabase db dump --db-url "<connection string>" --data-only -f backup.sql` (keep the file private).
- **Stay active:** Supabase pauses a Free project after **7 days without use**. Daily encoding keeps it awake. If it
  is ever paused (for example over a long holiday), open the Supabase dashboard and click **Restore**.
- **Limits:** the Free plan allows a 500 MB database, far more than this plant needs for years. Supabase →
  **Reports / Usage** shows usage. If you outgrow it, upgrading to Pro needs no data migration.
- **Password reset emails:** Supabase's built-in email sends only a few emails per hour. If people often need
  resets, an Admin can instead edit the user and give a new temporary password — or set up your own email
  (Authentication → Emails → SMTP settings).
- **People leaving:** Users → Edit → untick Active. Their history stays.
- **Changes to the app:** develop on a branch, check that `npm run check` passes, then merge to `main`. The deploy
  job applies new database migrations first, then publishes the new app.
