"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { EMPTY_PARTY, PartyForm } from "@/components/master/PartyForm";
import { Alert, Badge, Button, Card, Dialog, PageHeader, Spinner, TextField } from "@/components/ui";
import { plain, saveThen, saveMaster, useCollection } from "@/lib/master/data";
import { formatPeso, numberText, toNumber } from "@/lib/master/form";
import { customerSchema, materialSchema, type Customer, type Material } from "@/lib/master/schemas";

type DialogState = { kind: "closed" } | { kind: "customer"; record: Customer | null };

export default function CustomersPage() {
  const { can, actor } = useCurrentUser();
  const canManage = can("manageCustomers");

  const customersState = useCollection("customers", "name");
  const materialsState = useCollection("materials", "code");
  const customers = useMemo(
    () => (customersState.records ?? []).map((r) => customerSchema.parse(plain(r.data))),
    [customersState.records],
  );
  const sellable = useMemo(
    () =>
      (materialsState.records ?? []).map((r) => materialSchema.parse(plain(r.data))).filter((m) => m.type !== "raw"),
    [materialsState.records],
  );
  const nameOf = (code: string) => sellable.find((m) => m.code === code)?.name ?? code;

  const [dialog, setDialog] = useState<DialogState>({ kind: "closed" });
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const close = () => setDialog({ kind: "closed" });

  return (
    <>
      <PageHeader
        title="Customers"
        description="Credit terms and any customer-specific prices. Without a special price, the material's selling price applies."
        actions={
          canManage && <Button onClick={() => setDialog({ kind: "customer", record: null })}>Add customer</Button>
        }
      />
      <div className="space-y-4">
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {customersState.error && <Alert tone="error">{customersState.error}</Alert>}
        <Card>
          {!customersState.records ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Customers"
              rows={customers}
              rowKey={(c) => c.code}
              empty="No customers yet."
              columns={[
                {
                  header: "Customer",
                  cell: (c) => (
                    <>
                      <div className="font-medium">{c.name}</div>
                      <div className="font-mono text-xs text-slate-500">{c.code}</div>
                    </>
                  ),
                },
                { header: "Contact", cell: (c) => [c.contactPerson, c.phone].filter(Boolean).join(" · ") || "—" },
                { header: "Terms", cell: (c) => (c.creditTermsDays === 0 ? "Cash" : `${c.creditTermsDays} days`) },
                {
                  header: "Special prices",
                  cell: (c) =>
                    Object.keys(c.prices).length === 0
                      ? "—"
                      : Object.entries(c.prices)
                          .map(([code, price]) => `${nameOf(code)} ${formatPeso(price)}`)
                          .join(" · "),
                },
                {
                  header: "Status",
                  cell: (c) => (c.active ? <Badge tone="green">Active</Badge> : <Badge tone="red">Inactive</Badge>),
                },
                {
                  header: "",
                  cell: (c) =>
                    canManage && (
                      <Button variant="secondary" onClick={() => setDialog({ kind: "customer", record: c })}>
                        Edit
                      </Button>
                    ),
                },
              ]}
            />
          )}
        </Card>
      </div>

      <Dialog
        open={dialog.kind !== "closed"}
        title={dialog.kind === "customer" && dialog.record ? `Edit ${dialog.record.name}` : "Add customer"}
        onClose={close}
      >
        {dialog.kind === "customer" && (
          <CustomerForm
            customer={dialog.record}
            materials={sellable}
            existingCodes={customers.map((c) => c.code)}
            onCancel={close}
            onSubmit={(record) => {
              saveThen(
                saveMaster(actor, "customers", record, (dialog.record as Record<string, unknown> | null) ?? null),
                () => {
                  close();
                  setMessage({ tone: "success", text: `Saved ${record.name}.` });
                },
                (text) => window.alert(`Not saved: ${text}`),
              );
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function CustomerForm({
  customer,
  materials,
  existingCodes,
  onSubmit,
  onCancel,
}: {
  customer: Customer | null;
  materials: Material[];
  existingCodes: string[];
  onSubmit: (customer: Customer) => void;
  onCancel: () => void;
}) {
  const [tin, setTin] = useState(customer?.tin ?? "");
  const [terms, setTerms] = useState(numberText(customer?.creditTermsDays ?? 30));
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(customer?.prices ?? {}).map(([code, price]) => [code, numberText(price)])),
  );

  const priceValues = Object.fromEntries(
    Object.entries(prices)
      .filter(([, text]) => text.trim() !== "")
      .map(([code, text]) => [code, toNumber(text)]),
  );

  return (
    <PartyForm
      schema={customerSchema}
      initial={customer ?? EMPTY_PARTY}
      isNew={!customer}
      existingCodes={existingCodes}
      label="customer"
      extraValues={{ tin, creditTermsDays: toNumber(terms), prices: priceValues }}
      onSubmit={onSubmit}
      onCancel={onCancel}
      extraFields={
        <>
          <TextField label="TIN" value={tin} onChange={(e) => setTin(e.target.value)} />
          <TextField
            label="Credit terms (days)"
            inputMode="numeric"
            value={terms}
            onChange={(e) => setTerms(e.target.value)}
            hint="0 = cash"
          />
          <fieldset className="col-span-2">
            <legend className="mb-1 text-sm font-medium text-slate-700">Special prices (₱ per cu.m)</legend>
            <p className="mb-2 text-xs text-slate-500">Leave blank to use the standard selling price.</p>
            <div className="grid grid-cols-2 gap-2">
              {materials.map((m) => (
                <TextField
                  key={m.code}
                  label={m.name}
                  inputMode="decimal"
                  placeholder={`${formatPeso(m.sellingPrice)} (standard)`}
                  value={prices[m.code] ?? ""}
                  onChange={(e) => setPrices((p) => ({ ...p, [m.code]: e.target.value }))}
                />
              ))}
            </div>
          </fieldset>
        </>
      }
    />
  );
}
