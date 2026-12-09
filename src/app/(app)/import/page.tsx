"use client";

import { useRef, useState, type ChangeEvent } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { Alert, Button, Card, PageHeader, Spinner } from "@/components/ui";
import { friendlyError } from "@/lib/format";
import { useOpeningBalances } from "@/lib/master/data";
import { buildMasterWorkbook, downloadFile, readImportWorkbook } from "@/lib/master/excel";
import { formatQty } from "@/lib/master/form";
import { commitImport, loadExistingData } from "@/lib/master/importCommit";
import { planImport, planSize, type ImportPlan } from "@/lib/master/importPlan";
import { TIME_ZONE } from "@/lib/format";
import { useOnline } from "@/lib/useOnline";

type Stage =
  | { kind: "idle" }
  | { kind: "working"; label: string }
  | { kind: "review"; fileName: string; plan: ImportPlan; ignoredSheets: string[] }
  | { kind: "done"; saved: number }
  | { kind: "error"; message: string };

const SUMMARY_ROWS: { key: keyof ImportPlan; label: string }[] = [
  { key: "materials", label: "Materials" },
  { key: "materialCosts", label: "Standard costs" },
  { key: "designMixes", label: "Design mixes" },
  { key: "suppliers", label: "Suppliers" },
  { key: "haulers", label: "Haulers" },
  { key: "operators", label: "Operators" },
  { key: "trucks", label: "Trucks" },
  { key: "customers", label: "Customers (incl. special prices)" },
];

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format(new Date());
}

export default function ImportPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const includeCosts = can("viewCosts");
  const options = { canSeeCosts: includeCosts, canSetOpeningBalances: can("setOpeningBalances") };
  const [stage, setStage] = useState<Stage>({ kind: "idle" });
  const fileInput = useRef<HTMLInputElement>(null);

  const openingState = useOpeningBalances();
  const openingBalances = openingState.data ?? [];

  if (!can("importMasterData")) return <Alert tone="error">Only Admins and Managers can import master data.</Alert>;

  async function onDownload() {
    setStage({ kind: "working", label: "Preparing the workbook…" });
    try {
      const existing = await loadExistingData({ includeCosts });
      const buffer = await buildMasterWorkbook(
        {
          materials: [...existing.materials.values()],
          materialCosts: existing.materialCosts,
          designMixes: [...existing.designMixes.values()],
          suppliers: [...existing.suppliers.values()],
          haulers: [...existing.haulers.values()],
          operators: [...existing.operators.values()],
          trucks: [...existing.trucks.values()],
          customers: [...existing.customers.values()],
          openingBalances: [...existing.openingBalances.values()],
        },
        { includeCosts },
      );
      downloadFile(buffer, `CP-Inventory-master-data-${today()}.xlsx`);
      setStage({ kind: "idle" });
    } catch (err) {
      setStage({ kind: "error", message: friendlyError(err) });
    }
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setStage({ kind: "working", label: `Checking ${file.name}…` });
    try {
      const { sheets, ignoredSheets } = await readImportWorkbook(await file.arrayBuffer());
      const existing = await loadExistingData({ includeCosts });
      setStage({ kind: "review", fileName: file.name, plan: planImport(sheets, existing, options), ignoredSheets });
    } catch (err) {
      setStage({
        kind: "error",
        message: `Couldn't read ${file.name}. Is it an .xlsx file made from the template? (${friendlyError(err)})`,
      });
    }
  }

  async function onImport(plan: ImportPlan) {
    setStage({ kind: "working", label: "Importing…" });
    try {
      const saved = await commitImport(actor, plan, (done, total) =>
        setStage({ kind: "working", label: `Importing… ${done} of ${total}` }),
      );
      setStage({ kind: "done", saved });
    } catch (err) {
      setStage({
        kind: "error",
        message: `Nothing was imported: ${friendlyError(err)} Fix the problem and import the file again.`,
      });
    }
  }

  return (
    <>
      <PageHeader
        title="Excel import & export"
        description="Load master data and opening balances from Excel, or download everything to edit and import back."
      />
      <div className="space-y-6">
        {!online && <Alert tone="warning">Import and export need an internet connection.</Alert>}

        <Card title="1. Download the template">
          <p className="mb-3 text-sm text-slate-600">
            The workbook contains the current data on one sheet per type (Materials, Design Mixes, Suppliers, Haulers,
            Trucks, Customers, Customer Prices, Opening Balances) and an Instructions sheet. Edit it and import it back:
            existing codes are updated, new codes are added, nothing is deleted.
          </p>
          <Button variant="secondary" onClick={onDownload} disabled={!online || stage.kind === "working"}>
            Download workbook
          </Button>
          <p className="mt-3 text-sm text-slate-600">
            Setting up for the first time?{" "}
            <a href="/templates/CP-Inventory-starter.xlsx" download className="font-medium text-brand-700 underline">
              Download the starter workbook
            </a>{" "}
            with the plant&apos;s eight materials already listed; fill in the yellow cells.
          </p>
        </Card>

        <Card title="2. Import a workbook">
          <p className="mb-3 text-sm text-slate-600">
            Nothing is saved until you have reviewed the changes. If any row has a problem, nothing is imported.
          </p>
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            onChange={onFile}
            aria-label="Choose an Excel file to import"
          />
          <Button onClick={() => fileInput.current?.click()} disabled={!online || stage.kind === "working"}>
            Choose Excel file…
          </Button>

          <div className="mt-4 space-y-4">
            {stage.kind === "working" && <Spinner label={stage.label} />}
            {stage.kind === "error" && <Alert tone="error">{stage.message}</Alert>}
            {stage.kind === "done" && (
              <Alert tone="success">
                Import complete: {stage.saved} record{stage.saved === 1 ? "" : "s"} saved. Every change is in the audit
                log.
              </Alert>
            )}
            {stage.kind === "review" && (
              <Review stage={stage} onImport={onImport} onCancel={() => setStage({ kind: "idle" })} />
            )}
          </div>
        </Card>

        <Card title="Opening balances">
          <p className="mb-3 text-sm text-slate-600">
            Each material gets one opening balance, imported by an Admin on the Opening Balances sheet. It can&apos;t be
            edited afterwards; corrections are made with stock adjustments (Phase 4).
          </p>
          {!openingState.data ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Opening balances"
              rows={openingBalances}
              rowKey={(o) => o.code}
              empty="No opening balances yet."
              columns={[
                { header: "Material", cell: (o) => <span className="font-mono">{o.code}</span> },
                { header: "Quantity (cu.m)", numeric: true, cell: (o) => formatQty(o.quantity) },
                { header: "As of", cell: (o) => o.date },
              ]}
            />
          )}
        </Card>
      </div>
    </>
  );
}

function Review({
  stage,
  onImport,
  onCancel,
}: {
  stage: Extract<Stage, { kind: "review" }>;
  onImport: (plan: ImportPlan) => void;
  onCancel: () => void;
}) {
  const { plan, fileName, ignoredSheets } = stage;
  const changes = planSize(plan);
  const count = (key: keyof ImportPlan) => {
    const list = plan[key] as { before: unknown }[];
    return {
      created: list.filter((c) => c.before === null).length,
      updated: list.filter((c) => c.before !== null).length,
    };
  };
  const rows = [
    ...SUMMARY_ROWS.map(({ key, label }) => ({ label, ...count(key) })),
    { label: "Opening balances", created: plan.openingBalances.length, updated: 0 },
  ].filter((r) => r.created + r.updated > 0);

  return (
    <div className="space-y-4">
      <h3 className="font-medium">Review: {fileName}</h3>
      {ignoredSheets.length > 0 && (
        <Alert tone="info">Sheets ignored (names not recognised): {ignoredSheets.join(", ")}.</Alert>
      )}
      {plan.errors.length > 0 ? (
        <>
          <Alert tone="error">
            {plan.errors.length} problem{plan.errors.length === 1 ? "" : "s"} found. Fix these rows in Excel and choose
            the file again. Nothing has been imported.
          </Alert>
          <DataTable
            caption="Import problems"
            rows={plan.errors.map((e, i) => ({ ...e, id: String(i) }))}
            rowKey={(e) => e.id}
            columns={[
              { header: "Sheet", cell: (e) => e.sheet },
              { header: "Row", numeric: true, cell: (e) => (e.row > 0 ? e.row : "—") },
              { header: "Problem", cell: (e) => e.message },
            ]}
          />
        </>
      ) : changes === 0 ? (
        <Alert tone="info">Everything in this file already matches the system ({plan.unchanged} unchanged rows).</Alert>
      ) : (
        <>
          <DataTable
            caption="Changes to import"
            rows={rows}
            rowKey={(r) => r.label}
            columns={[
              { header: "Type", cell: (r) => r.label },
              { header: "New", numeric: true, cell: (r) => r.created },
              { header: "Updated", numeric: true, cell: (r) => r.updated },
            ]}
          />
          <p className="text-sm text-slate-600">{plan.unchanged} rows are unchanged and will be skipped.</p>
          <div className="flex gap-2">
            <Button onClick={() => onImport(plan)}>
              Import {changes} change{changes === 1 ? "" : "s"}
            </Button>
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
