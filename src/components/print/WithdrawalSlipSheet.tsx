"use client";

import type { IssuanceEntry } from "@/lib/ledger/entries";
import { formatQty } from "@/lib/master/form";
import { Blank, PrintHeading, PrintSheet } from "./usePrintSheet";

/**
 * The material boxes printed on F-IM-2.1b, in the paper form's order. `code` is checked
 * against the material code (without spaces, dots and dashes) first; `name` against the
 * name only when the code says nothing, and only when exactly one box matches.
 */
const BOXES: { label: string; code: RegExp; name: RegExp }[] = [
  { label: "G-1", code: /^G1$/, name: /(?<![\w.])G-?1(?![\w.\/-])/ },
  { label: "G 3/4", code: /^(AGG|G)34$/, name: /(?<![\d./])3\/4(?![\d./])/ },
  { label: "G 3/8", code: /^(AGG|G)38$/, name: /(?<![\d./])3\/8(?![\d./])/ },
  { label: "S-1", code: /^S1$/, name: /(?<![\w.])S-?1(?![\w.\/-])/ },
  { label: "Filling Materials", code: /^FILL(ING)?$/, name: /\bFILL(ING)?\b/ },
  { label: "Cement Hauling", code: /^CEMENT$/, name: /\bCEMENT\b/ },
  { label: "Boulders", code: /^BOULDERS?$/, name: /\bBOULDERS?\b/ },
];

/** Which box to tick for a material; null means "Others". */
export function slipBox(code: string, name: string): string | null {
  const plainCode = code.toUpperCase().replace(/[\s.\-_]/g, "");
  const byCode = BOXES.find((b) => b.code.test(plainCode));
  if (byCode) return byCode.label;
  const text = name.toUpperCase().replace(/¾/g, "3/4").replace(/⅜/g, "3/8");
  const byName = BOXES.filter((b) => b.name.test(text));
  return byName.length === 1 ? byName[0].label : null;
}

function Box({ checked, label }: { checked: boolean; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="inline-flex h-4 w-4 items-center justify-center border border-black text-xs leading-none">
        {checked ? "✓" : ""}
      </span>
      {label}
    </div>
  );
}

/** F-IM-2.1b Withdrawal Slip (Aggregates), laid out like the coded paper form. */
export function WithdrawalSlipSheet({
  entry,
  customer,
  materialName,
}: {
  entry: IssuanceEntry;
  customer: string;
  materialName: string;
}) {
  const box = slipBox(entry.materialCode, materialName);
  const qtyVol =
    entry.volumeMethod === "weighbridge"
      ? `${formatQty(entry.netWeight)} t = ${formatQty(entry.quantity)} cu.m`
      : `${formatQty(entry.quantity)} cu.m`;
  return (
    <PrintSheet>
      <div className="mx-auto max-w-[190mm]">
        <PrintHeading title="WITHDRAWAL SLIP (AGGREGATES)" code="F-IM-2.1b" rev="Rev. 0 11/04/2024" />
        <div className="mb-4 ml-auto w-64 space-y-1">
          <Blank label="WS No.:" value={entry.slipNumber} />
          <Blank label="Date:" value={entry.date} />
        </div>
        <div className="mb-3 grid grid-cols-3 gap-x-6 gap-y-2">
          <Blank label="Customer:" value={customer} className="col-span-2" />
          <div />
          <Blank label="Address / Project:" value={entry.addressProject} className="col-span-2" />
          <Blank label="PO/RS :" value={`${entry.docType}# ${entry.docNumber}`} />
          <Blank label="Driver:" value={entry.driver} />
          <Blank label="Helper :" value={entry.helper} />
          <Blank label="Body# / Plate# :" value={entry.plateNumber} />
        </div>
        <div className="mt-6 grid grid-cols-[1fr_1fr_1.2fr] gap-6 border border-black p-4">
          <div className="space-y-2">
            <div className="font-semibold">Materials :</div>
            {BOXES.slice(0, 4).map((b) => (
              <Box key={b.label} label={b.label} checked={box === b.label} />
            ))}
            <div className="pt-2 text-xs">Code: {entry.materialCode}</div>
          </div>
          <div className="space-y-2 pt-7">
            {BOXES.slice(4).map((b) => (
              <Box key={b.label} label={b.label} checked={box === b.label} />
            ))}
            <div className="flex items-center gap-2">
              <span className="inline-flex h-4 w-4 items-center justify-center border border-black text-xs">
                {box === null ? "✓" : ""}
              </span>
              Others:
              <span className="flex-1 border-b border-black font-semibold">{box === null ? materialName : ""}</span>
            </div>
          </div>
          <div className="space-y-2">
            <div className="font-semibold">Dimensions :</div>
            <Blank label="LENGTH" value={entry.length ? `${entry.length} m` : ""} />
            <Blank label="WIDTH" value={entry.width ? `${entry.width} m` : ""} />
            <Blank label="HEIGHT" value={entry.height ? `${entry.height} m` : ""} />
            <Blank label="QTY / VOL" value={qtyVol} />
            {entry.volumeMethod === "weighbridge" && (
              <div className="text-xs">
                Weighbridge: {formatQty(entry.loadedWeight)} t loaded − {formatQty(entry.emptyWeight)} t empty
              </div>
            )}
          </div>
        </div>
        {entry.remarks && <Blank label="Remarks:" value={entry.remarks} className="mt-4" />}
        <div className="mt-14 grid grid-cols-3 gap-8 text-center text-sm">
          {[
            ["Checked & Measured by:", entry.checkedBy],
            ["Approved by:", entry.approvedBy],
            ["Received by:", entry.receivedBy],
          ].map(([label, name]) => (
            <div key={label}>
              <div className="mb-8 text-left">{label}</div>
              <div className="border-t border-black pt-1 font-semibold">{name || " "}</div>
            </div>
          ))}
        </div>
      </div>
    </PrintSheet>
  );
}
