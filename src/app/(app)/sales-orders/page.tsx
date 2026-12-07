"use client";

import { useMemo, useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { DataTable } from "@/components/DataTable";
import { FormErrors } from "@/components/master/PartyForm";
import { Alert, Badge, Button, Card, Dialog, PageHeader, SelectField, Spinner, TextField } from "@/components/ui";
import { orderFullyHauled, priceFor, salesOrderProgress, type SalesOrder } from "@/lib/billing/billing";
import { createSalesOrder, setSalesOrderStatus, useOrderHauls, useSalesOrders } from "@/lib/billing/data";
import { friendlyError } from "@/lib/format";
import { activeOnly, todayInManila, useMasters, type Masters } from "@/lib/ledger/data";
import { formatPeso, formatQty, toNumber } from "@/lib/master/form";
import { useOnline } from "@/lib/useOnline";

const STATUS: Record<SalesOrder["status"], { tone: "sky" | "green" | "slate"; label: string }> = {
  open: { tone: "sky", label: "Open" },
  completed: { tone: "green", label: "Completed" },
  cancelled: { tone: "slate", label: "Cancelled" },
};

export default function SalesOrdersPage() {
  const { can, actor } = useCurrentUser();
  const online = useOnline();
  const masters = useMasters();
  const { items: orders, error } = useSalesOrders();
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const shown = (orders ?? []).filter((o) => filter === "all" || o.status === "open");
  const hauls = useOrderHauls(shown.map((o) => o.id));

  async function run<T>(action: () => Promise<T>, success: string | ((result: T) => string)) {
    setMessage(null);
    try {
      const result = await action();
      setMessage({ tone: "success", text: typeof success === "string" ? success : success(result) });
    } catch (err) {
      setMessage({ tone: "error", text: friendlyError(err) });
    }
  }

  if (!can("manageSalesOrders")) return <Alert tone="error">You don&apos;t have access to sales orders.</Alert>;

  return (
    <>
      <PageHeader
        title="Sales orders"
        description="Customer orders with their P.O. number and agreed prices. The checkers link each haul to its order."
        actions={
          <Button onClick={() => setCreating(true)} disabled={!online || !masters.ready}>
            New sales order
          </Button>
        }
      />
      <div className="space-y-4">
        {!online && <Alert tone="warning">Creating and changing sales orders needs an internet connection.</Alert>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {error && <Alert tone="error">{error}</Alert>}
        <div className="flex gap-2" role="tablist" aria-label="Show">
          {(["open", "all"] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              onClick={() => setFilter(f)}
              className={`rounded-full border px-4 py-1.5 text-sm font-medium ${filter === f ? "border-slate-800 bg-slate-800 text-white" : "border-slate-300 bg-white"}`}
            >
              {f === "open" ? "Open orders" : "All orders"}
            </button>
          ))}
        </div>
        <Card>
          {!orders || !hauls || !masters.ready ? (
            <Spinner />
          ) : (
            <DataTable
              caption="Sales orders"
              rows={shown}
              rowKey={(o) => o.id}
              empty={filter === "open" ? "No open sales orders." : "No sales orders yet."}
              columns={[
                {
                  header: "Order",
                  className: "whitespace-nowrap",
                  cell: (o) => (
                    <>
                      <div className="font-mono font-medium">{o.soNumber}</div>
                      <div className="text-xs text-slate-500">{o.date}</div>
                    </>
                  ),
                },
                {
                  header: "Customer / P.O.",
                  cell: (o) => (
                    <>
                      <div>{masters.customers.get(o.customerCode)?.name ?? o.customerCode}</div>
                      {o.customerPo && <div className="text-xs text-slate-500">P.O. {o.customerPo}</div>}
                    </>
                  ),
                },
                {
                  header: "Ordered · hauled · remaining (cu.m)",
                  cell: (o) => (
                    <ul className="space-y-0.5">
                      {salesOrderProgress(o, hauls).map((line) => (
                        <li key={line.materialCode} className="tabular-nums">
                          <span className="font-medium">
                            {masters.materials.get(line.materialCode)?.name ?? line.materialCode}
                          </span>{" "}
                          {formatQty(line.orderedQty)} · {formatQty(line.hauledQty)} ·{" "}
                          <span className={line.remainingQty < 0 ? "font-semibold text-red-700" : ""}>
                            {formatQty(line.remainingQty)}
                          </span>{" "}
                          <span className="text-xs text-slate-500">@ {formatPeso(line.unitPrice)}</span>
                        </li>
                      ))}
                    </ul>
                  ),
                },
                {
                  header: "Status",
                  cell: (o) => (
                    <>
                      <Badge tone={STATUS[o.status].tone}>{STATUS[o.status].label}</Badge>
                      {o.status === "open" && orderFullyHauled(salesOrderProgress(o, hauls)) && (
                        <div className="text-xs text-emerald-700">Fully hauled</div>
                      )}
                    </>
                  ),
                },
                {
                  header: "",
                  className: "whitespace-nowrap text-right",
                  cell: (o) =>
                    o.status === "open" ? (
                      <span className="inline-flex gap-2">
                        <Button
                          variant="ghost"
                          disabled={!online}
                          onClick={() =>
                            run(() => setSalesOrderStatus(actor, o, "cancelled"), `${o.soNumber} cancelled.`)
                          }
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="secondary"
                          disabled={!online}
                          onClick={() =>
                            run(() => setSalesOrderStatus(actor, o, "completed"), `${o.soNumber} completed.`)
                          }
                        >
                          Complete
                        </Button>
                      </span>
                    ) : o.status === "completed" ? (
                      <Button
                        variant="ghost"
                        disabled={!online}
                        onClick={() => run(() => setSalesOrderStatus(actor, o, "open"), `${o.soNumber} reopened.`)}
                      >
                        Reopen
                      </Button>
                    ) : null,
                },
              ]}
            />
          )}
        </Card>
      </div>

      <Dialog open={creating} title="New sales order" onClose={() => setCreating(false)}>
        {creating && (
          <OrderForm
            masters={masters}
            onCancel={() => setCreating(false)}
            onSubmit={(order) => {
              setCreating(false);
              void run(
                () => createSalesOrder(actor, order),
                ({ number }) => `Created ${number}.`,
              );
            }}
          />
        )}
      </Dialog>
    </>
  );
}

function OrderForm({
  masters,
  onSubmit,
  onCancel,
}: {
  masters: Masters;
  onSubmit: (order: Parameters<typeof createSalesOrder>[1]) => void;
  onCancel: () => void;
}) {
  const customers = activeOnly(masters.customers);
  const products = activeOnly(masters.materials).filter(([, m]) => m.type !== "raw");
  const today = todayInManila();
  const [customerCode, setCustomerCode] = useState(customers[0]?.[0] ?? "");
  const [customerPo, setCustomerPo] = useState("");
  const [date, setDate] = useState(today);
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState([{ materialCode: products[0]?.[0] ?? "", orderedQty: "", unitPrice: "" }]);
  const [errors, setErrors] = useState<string[]>([]);

  const defaultPrice = useMemo(
    () => (materialCode: string) =>
      priceFor(
        { id: "", date, qdrNumber: "", customerCode, customerPo: "", materialCode, quantity: 0, plateNumber: "" },
        {
          salesOrders: new Map(),
          customerPrices: masters.customers.get(customerCode)?.prices ?? {},
          standardPrices: new Map([...masters.materials].map(([code, m]) => [code, m.sellingPrice])),
        },
      ).unitPrice,
    [masters, customerCode, date],
  );

  function submit() {
    const problems: string[] = [];
    if (!customerCode) problems.push("Choose a customer.");
    const parsed = lines.map((l) => ({
      materialCode: l.materialCode,
      orderedQty: toNumber(l.orderedQty),
      unitPrice: l.unitPrice.trim() === "" ? defaultPrice(l.materialCode) : toNumber(l.unitPrice),
    }));
    if (parsed.some((l) => !(l.orderedQty > 0))) problems.push("Each line needs an ordered quantity greater than 0.");
    if (parsed.some((l) => !(l.unitPrice >= 0))) problems.push("Prices can't be negative.");
    if (new Set(parsed.map((l) => l.materialCode)).size !== parsed.length)
      problems.push("Each material can appear only once.");
    if (date > today) problems.push("The order date can't be in the future.");
    if (problems.length > 0) {
      setErrors(problems);
      return;
    }
    onSubmit({ customerCode, customerPo: customerPo.trim(), date, lines: parsed, notes: notes.trim() });
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <FormErrors errors={errors} />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          label="Customer"
          value={customerCode}
          onChange={(e) => setCustomerCode(e.target.value)}
          className="col-span-2"
        >
          {customers.map(([code, c]) => (
            <option key={code} value={code}>
              {c.name}
            </option>
          ))}
        </SelectField>
        <TextField label="Customer P.O. #" value={customerPo} onChange={(e) => setCustomerPo(e.target.value)} />
        <TextField label="Order date" type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium text-slate-700">Materials</legend>
        {lines.map((line, i) => (
          <div key={i} className="flex items-end gap-2">
            <SelectField
              label="Material"
              value={line.materialCode}
              className="flex-1"
              onChange={(e) =>
                setLines((ls) => ls.map((l, j) => (j === i ? { ...l, materialCode: e.target.value } : l)))
              }
            >
              {products.map(([code, m]) => (
                <option key={code} value={code}>
                  {m.name}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Qty (cu.m)"
              inputMode="decimal"
              className="w-24"
              value={line.orderedQty}
              onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, orderedQty: e.target.value } : l)))}
            />
            <TextField
              label="Price/cu.m"
              inputMode="decimal"
              className="w-28"
              placeholder={String(defaultPrice(line.materialCode))}
              value={line.unitPrice}
              onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, unitPrice: e.target.value } : l)))}
            />
            {lines.length > 1 && (
              <Button
                variant="ghost"
                aria-label={`Remove line ${i + 1}`}
                onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
              >
                ✕
              </Button>
            )}
          </div>
        ))}
        {lines.length < 10 && (
          <Button
            variant="ghost"
            onClick={() =>
              setLines((ls) => [...ls, { materialCode: products[0]?.[0] ?? "", orderedQty: "", unitPrice: "" }])
            }
          >
            + Add material
          </Button>
        )}
        <p className="text-xs text-slate-500">
          A blank price uses the customer&apos;s special price or the standard price.
        </p>
      </fieldset>
      <TextField label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Create sales order</Button>
      </div>
    </form>
  );
}
