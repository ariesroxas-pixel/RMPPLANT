"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { Badge, Button, PageHeader } from "@/components/ui";
import type { Role } from "@/lib/roles";

interface Guide {
  id: string;
  title: string;
  /** Who the guide is mainly for. */
  roles: Role[];
  body: ReactNode;
}

const L = ({ href, children }: { href: string; children: ReactNode }) => (
  <Link href={href} className="font-medium text-sky-700 underline print:text-black print:no-underline">
    {children}
  </Link>
);

const GUIDES: Guide[] = [
  {
    id: "basics",
    title: "The basics (everyone)",
    roles: ["admin", "manager", "inventoryController", "billing", "staff", "auditor"],
    body: (
      <ul>
        <li>Sign in once on each computer while online. After that the app opens and works even without internet.</li>
        <li>
          The badge at the top shows <strong>Online</strong> or <strong>Offline</strong>. Offline, keep encoding
          deliveries, hauls and loader forms: they are saved on the computer and marked <em>Waiting to sync</em> until
          the internet is back. Master data, approvals and billing need the internet.
        </li>
        <li>
          If an entry shows <em>Not saved</em>, the server refused it (the reason is shown, for example a closed month).
          Fix the problem, type the entry again, then click <em>Discard</em> on the refused one.
        </li>
        <li>Install it like a program: in Chrome or Edge, click the install icon in the address bar.</li>
        <li>
          Entries are never edited or deleted. A mistake is fixed with a <em>reversal</em> (ask the Inventory
          Controller). Every change is recorded in the audit log.
        </li>
        <li>Forgot your password? On the sign-in page type your email and click &quot;Forgot password?&quot;.</li>
      </ul>
    ),
  },
  {
    id: "staff",
    title: "Checkers (Carmela, Alberto): daily encoding",
    roles: ["staff"],
    body: (
      <>
        <h4>Deliveries (boulders, RCA)</h4>
        <ol>
          <li>
            Open <L href="/deliveries/">Deliveries</L>. Check the date, supplier and material (they stay filled in for
            the next slip).
          </li>
          <li>Type the Q.DR#, the truck plate # and the quantity in cu.m. Press Enter to save.</li>
          <li>The cursor returns to Q.DR# for the next slip. The green line confirms what was saved.</li>
        </ol>
        <h4>Hauling (trucks leaving with aggregates)</h4>
        <ol>
          <li>
            Open <L href="/hauling/">Hauling</L>. Choose the customer, material and truck (the hauler fills in itself).
          </li>
          <li>
            If the customer has a sales order, pick it: the P.O. fills in and you see how much is left on the order.
          </li>
          <li>Type the Q.DR#. If the truck was weighed, type the weighbridge tons; otherwise leave it blank.</li>
          <li>Check the quantity shown next to Save, then press Enter.</li>
        </ol>
        <h4>Loader bucket forms (from the operators)</h4>
        <ol>
          <li>
            Open <L href="/loader-forms/">Loader bucket forms</L> and choose the tab: Crusher feed, Production, Waste
            (estimate) or Blending.
          </li>
          <li>Pick the operator, the material (or design mix for blending), and type the number of buckets.</li>
          <li>The app converts buckets to cu.m and tons. For waste, type the estimated cu.m.</li>
        </ol>
        <h4>If something looks wrong</h4>
        <ul>
          <li>
            <strong>&quot;Q.DR# is already used&quot;</strong>: check the paper slip. Go back and fix the number, or
            save anyway only if it truly is a second slip with the same number.
          </li>
          <li>
            <strong>Wrong entry saved</strong>: tell Erwin the Q.DR# and what was wrong. He requests a reversal; you
            then encode it again correctly.
          </li>
          <li>
            <strong>&quot;Not saved&quot;</strong> in red: the month may already be closed, or a master record is
            missing. Tell Erwin.
          </li>
          <li>
            Before month-end, make sure your computer is online so all &quot;Waiting to sync&quot; entries are sent.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "controller",
    title: "Inventory Controller (Erwin): daily and month-end",
    roles: ["inventoryController"],
    body: (
      <>
        <h4>Every day</h4>
        <ul>
          <li>
            Open the <L href="/">Dashboard</L>: Today&apos;s alerts shows negative and low stock, duplicate Q.DR# and
            approvals waiting.
          </li>
          <li>
            Check <L href="/stock/">Stock balances</L> and its Flags. Investigate negative stock (missing production or
            delivery?) and duplicates.
          </li>
          <li>
            For a wrong entry: <L href="/adjustments/">Adjustments</L> → Reverse a wrong entry → find it by Q.DR# →
            Request reversal. Aries approves it.
          </li>
        </ul>
        <h4>Month-end</h4>
        <ol>
          <li>
            Make sure Carmela&apos;s and Alberto&apos;s computers are online and nothing is &quot;Waiting to sync&quot;.
          </li>
          <li>
            Record the stockpile survey: Adjustments → Set to counted quantity, for each material (waste included).
          </li>
          <li>Get the adjustments approved (Aries).</li>
          <li>
            <L href="/periods/">Period closing &amp; MUR</L> → Close month → check the closing balances → confirm.
          </li>
          <li>Download the three MURs (Boulders, RCA, Aggregates) and file them as usual.</li>
        </ol>
      </>
    ),
  },
  {
    id: "auditor",
    title: "Inventory Accuracy Specialist (Mike): surveys and checks",
    roles: ["auditor"],
    body: (
      <ul>
        <li>
          After a stockpile survey: <L href="/adjustments/">Adjustments</L> → Request an adjustment → material →
          &quot;Set to counted quantity&quot; → type the counted cu.m. The app shows the difference from the book
          balance. Add the survey reference in Notes and send for approval.
        </li>
        <li>
          Review the <L href="/audit/">Audit log</L> for unusual changes (prices, factors, approvals, voids).
        </li>
        <li>
          Use <L href="/reports/">Reports</L>: crusher yield, hauling (weighbridge vs truck-volume differences per
          truck) and movement history per material.
        </li>
        <li>You can see quantities but not costs or invoices, and you can&apos;t approve your own requests.</li>
      </ul>
    ),
  },
  {
    id: "manager",
    title: "Inventory Management Head (Aries): approvals and control",
    roles: ["manager", "admin"],
    body: (
      <ul>
        <li>
          <L href="/adjustments/">Adjustments</L>: approve or reject requests (never your own). Approval updates stock
          immediately, dated today.
        </li>
        <li>
          <L href="/periods/">Period closing</L>: you can reopen the most recently closed month if a late correction is
          needed; Erwin closes it again.
        </li>
        <li>
          <L href="/materials/">Materials</L>: bucket capacities, unit weights, standard costs and prices. Changes apply
          to new entries only.
        </li>
        <li>
          <L href="/users/">Users</L>: add people with a temporary password, change roles, deactivate leavers (users are
          never deleted).
        </li>
        <li>
          <L href="/settings/">Company settings</L>: company details on invoices, MUR site location, VAT, and daily
          email alerts.
        </li>
      </ul>
    ),
  },
  {
    id: "billing",
    title: "Billing (Aries, Erwin): orders, invoices, collections",
    roles: ["billing"],
    body: (
      <ol>
        <li>
          <L href="/sales-orders/">Sales orders</L>: create one per customer P.O. with the agreed prices, so checkers
          can link hauls to it.
        </li>
        <li>
          <L href="/invoices/">Invoices</L>: choose the customer; their uninvoiced hauls appear with prices. Untick any
          to leave for later, then Issue. Use View / print for the paper copy.
        </li>
        <li>
          <L href="/payments/">Payments</L>: choose the customer and amount; it is applied to the oldest invoices first
          (you can change the split). Extra money stays as an advance; use Apply advance later.
        </li>
        <li>
          <L href="/receivables/">Receivables &amp; SOA</L>: aging by days overdue, and Statements of Account to print
          or send as Excel.
        </li>
        <li>
          Mistakes: a Manager voids a wrong invoice (only when no payment is applied) and you issue a new one; a bounced
          check is voided on the Payments page.
        </li>
      </ol>
    ),
  },
];

export default function HelpPage() {
  const { profile } = useCurrentUser();
  const mine = (g: Guide) => g.roles.some((r) => profile.roles.includes(r));
  const ordered = [...GUIDES.filter(mine), ...GUIDES.filter((g) => !mine(g))];

  return (
    <>
      <PageHeader
        title="Help"
        description="Short guides for each role. Your guides are first."
        actions={
          <Button variant="secondary" onClick={() => window.print()} className="print:hidden">
            Print guides
          </Button>
        }
      />
      <nav aria-label="Guides" className="mb-6 flex flex-wrap gap-2 print:hidden">
        {ordered.map((g) => (
          <a
            key={g.id}
            href={`#${g.id}`}
            className="rounded-full border border-slate-300 bg-white px-3 py-1 text-sm hover:bg-slate-50"
          >
            {g.title.split(":")[0]}
          </a>
        ))}
      </nav>
      <div className="space-y-6">
        {ordered.map((g) => (
          <section
            key={g.id}
            id={g.id}
            className="help-guide rounded-lg border border-slate-200 bg-white p-5 break-inside-avoid print:border-0 print:p-0"
          >
            <h2 className="mb-3 flex flex-wrap items-center gap-2 text-lg font-semibold">
              {g.title}
              {mine(g) && <Badge tone="sky">For you</Badge>}
            </h2>
            <div className="space-y-2 text-sm leading-relaxed [&_h4]:mt-3 [&_h4]:font-semibold [&_li]:mb-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
              {g.body}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}
