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
  <Link href={href} className="font-medium text-brand-700 underline print:text-black print:no-underline">
    {children}
  </Link>
);

const GUIDES: Guide[] = [
  {
    id: "new",
    title: "What's new",
    roles: ["admin", "manager", "inventoryController", "billing", "staff", "auditor"],
    body: (
      <ul>
        <li>
          <strong>Automatic numbers:</strong> LBB#, LBA#, WS No. and stock adjustments (ADJ) are numbered by the system
          when saved: LBB-000001, LBA-000001, WS-000001, ADJ-000001. Leave the number box alone.
        </li>
        <li>
          <strong>Volume by L × W × H or weighbridge</strong> on <L href="/deliveries/">Receive delivery</L> and the{" "}
          <L href="/withdrawals/">Withdrawal slip</L>: choose the method, then type the truck body length, width and
          height, or the empty and loaded weights (net ÷ unit weight). Trucks with their body dimensions in{" "}
          <L href="/suppliers/">Suppliers, trucks &amp; operators</L> fill in L × W × H when the plate is typed.
        </li>
        <li>
          <strong>Production:</strong> choose Loader bucket or Mobile Automation first. Boulders (LBB#) are counted per
          hour; aggregates (LBA#) are encoded at the end of the day as one total per material. Encode the day&apos;s
          waste first; the <L href="/production-summary/">Production summary</L> shows each aggregate as a % of
          (boulders hauled − waste).
        </li>
        <li>
          <strong>PO:</strong> price per item and RS# reference; find a PO# in{" "}
          <L href="/po-monitoring/">Purchase order monitoring</L>. <strong>RS/PO:</strong> type the item code or
          description (the other fills in), and the address / project, which shows on the withdrawal slip. RS/PO status:
          open, in progress, closed.
        </li>
        <li>
          <strong>Print:</strong> each withdrawal slip (F-IM-2.1b), stock adjustments (ADJ) and every report. The{" "}
          <L href="/stock-card/">Stock card (movement)</L> shows each In and Out with cost and remarks.
        </li>
        <li>
          <strong>Announcements</strong> from the Head show on the dashboard, with last month vs this month charts.
        </li>
      </ul>
    ),
  },
  {
    id: "basics",
    title: "The basics (everyone)",
    roles: ["admin", "manager", "inventoryController", "billing", "staff", "auditor"],
    body: (
      <ul>
        <li>Sign in once on each computer while online. After that the app opens and works even without internet.</li>
        <li>
          The badge at the top shows <strong>Online</strong> or <strong>Offline</strong>. Offline, keep encoding
          deliveries, hauling, loader bucket forms and withdrawals: they are saved on the computer and marked{" "}
          <em>Waiting to sync</em> until the internet is back. Encoding POs and RS, master data and approvals need the
          internet.
        </li>
        <li>
          If an entry shows <em>Not saved</em>, the server refused it (the reason is shown, for example a closed month).
          Fix the problem, type the entry again, then click <em>Discard</em> on the refused one.
        </li>
        <li>Install it like a program: in Chrome or Edge, click the install icon in the address bar.</li>
        <li>
          Saved entries, POs and RS/POs are changed only with the Admin&apos;s approval: click <em>Edit</em> or{" "}
          <em>Void</em> in the list, give the reason and send it. The Admin approves it in{" "}
          <L href="/adjustments/">Approvals &amp; adjustments</L> (never their own request). Until then the entry stays
          as it is. Every change is recorded in the audit log.
        </li>
        <li>
          Sign in: click your name under <em>Quick select account</em> (or type your username, the part of your email
          before the @), then type your password.
        </li>
        <li>
          Forgot your password? Select your name, click &quot;Forgot your password?&quot;, or ask an Admin to reset it.
        </li>
      </ul>
    ),
  },
  {
    id: "staff",
    title: "Checkers (Carmela, Alberto): daily encoding",
    roles: ["staff"],
    body: (
      <>
        <h4>Receiving: purchase orders and deliveries (Boulders, RCA)</h4>
        <ol>
          <li>
            MIC staff first encode the PO in <L href="/purchase-orders/">Purchase order entry</L>: PO#, supplier, date
            and the materials ordered (cu.m). If a raw material is missing, an Admin or Manager clicks <em>Add item</em>
            .
          </li>
          <li>
            When a truck arrives, open <L href="/deliveries/">Receive delivery</L> and type the PO#. The supplier and
            the PO&apos;s materials with their balances appear.
          </li>
          <li>Pick the material, type the supplier DR / Q.DR#, the truck plate # and the cu.m. Press Enter to save.</li>
          <li>
            The cu.m is added to RMP Plant stock and taken off the PO balance. Check{" "}
            <L href="/po-monitoring/">PO monitoring</L> and the <L href="/receiving-log/">Receiving log</L>.
          </li>
        </ol>
        <h4>Production</h4>
        <p>
          On every form, choose <strong>Encode in: Loader buckets or Tonnes</strong>. Buckets are multiplied by the
          material&apos;s bucket capacity; tonnes are divided by its unit weight. A material without that factor in
          Materials can only be encoded in the other measure.
        </p>
        <ol>
          <li>
            <L href="/hauling/">Loader bucket form - Boulders</L> (F-PR-3.3): copy the paper form. Type the LBB#, date,
            operator and material, then the bucket loads (or tonnes) and any issues for each hour (7:00am to 7:00am).
            The day&apos;s total is taken out of stock.
          </li>
          <li>
            <L href="/loader-forms/">Loader bucket form - Aggregates</L> (F-PR-3.4): encoded at the end of the day.
            Choose Loader bucket or Mobile Automation (tonnes), then type the day&apos;s total of G1, G3/4, G3/8 and S1.
            Each material&apos;s total is added to stock; the LBA# is given automatically. Waste estimates and blending
            are on the same page.
          </li>
          <li>
            See totals per day in the <L href="/production-summary/">Production summary</L>.
          </li>
        </ol>
        <h4>Issuance: RS / PO and withdrawal slips</h4>
        <ol>
          <li>
            Encode the request in <L href="/requisitions/">RS / PO entry</L>: RS for the Batching Plant, Asphalt Plant
            or Concrete Product Solutions; PO for project sites. Add each item with its qty and unit, date needed,
            requested by and approved by.
          </li>
          <li>
            When the truck loads, open <L href="/withdrawals/">Withdrawal slip</L> (F-IM-2.1b) and copy the paper slip:
            WS No., date, PO/RS#, driver, helper, body/plate#, the material, and the Qty/Vol in tonnes or loader buckets
            (your choice). The system converts it to cu.m with the material&apos;s unit weight or bucket capacity. An
            RS/PO must be encoded first; partial withdrawals are fine.
          </li>
          <li>
            Follow up in <L href="/issuance-report/">Issuance monitoring</L> (requested vs issued vs remaining).
          </li>
        </ol>
        <h4>If something looks wrong</h4>
        <ul>
          <li>
            <strong>&quot;Q.DR# is already used&quot;</strong>: check the paper slip. Go back and fix the number, or
            save anyway only if it truly is a second slip with the same number.
          </li>
          <li>
            <strong>Wrong entry saved</strong>: find it in the list under the form and click <em>Edit</em> (the form
            fills in; correct it, give the reason, then <em>Send edit for approval</em>) or <em>Void</em> (double
            entry). The Admin approves it.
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
            Open the <L href="/">Dashboard</L>: stock on hand with reorder and critical levels, deliveries and output
            per day; Today&apos;s alerts shows negative and low stock, duplicate Q.DR# and approvals waiting.
          </li>
          <li>
            Check <L href="/stock/">Stock balances</L> and its Flags. Investigate negative stock (missing production or
            delivery?) and duplicates.
          </li>
          <li>
            For a wrong entry: Edit or Void it from its page, or <L href="/adjustments/">Approvals &amp; adjustments</L>{" "}
            → Void a wrong entry. The Admin approves it.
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
          Use <L href="/reports/">Reports</L>: crusher yield, blending, movement history per material and fast / slow
          movers.
        </li>
        <li>You can see quantities but not costs, and you can&apos;t approve your own requests.</li>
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
          <L href="/adjustments/">Approvals &amp; adjustments</L>: approve or reject requests (never your own). Only an
          Admin decides voids and edits of entries, POs and RS/POs; stock adjustments can be decided by a Manager or
          Admin. A void is reversed today; an edit replaces the entry with the corrected one.
        </li>
        <li>
          <L href="/periods/">Period closing</L>: you can reopen the most recently closed month if a late correction is
          needed; Erwin closes it again.
        </li>
        <li>
          <L href="/materials/">Materials</L>: reorder points, critical levels, standard costs and prices. Only Admin
          can change the conversion factors (bucket capacity, unit weight). Both are optional: leave one blank if that
          material is never encoded that way. Changes apply to new entries only.
        </li>
        <li>
          <L href="/users/">Users</L>: add people with a temporary password, change roles, deactivate leavers (users are
          never deleted).
        </li>
        <li>
          <L href="/settings/">Company settings</L>: company details, MUR site location, turning on Mobile Automation,
          and daily email alerts.
        </li>
      </ul>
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
