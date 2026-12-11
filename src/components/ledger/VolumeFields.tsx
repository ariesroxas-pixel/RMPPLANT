"use client";

import { TextField } from "@/components/ui";
import { VOLUME_METHODS, VOLUME_METHOD_LABELS, volumeOf, type VolumeMethod } from "@/lib/ledger/entries";
import { formatQty, numberText, optionalNumber } from "@/lib/master/form";
import { plateId, type Material, type Truck } from "@/lib/master/schemas";
import { roundQty } from "@/lib/units";

/** The LxWxH / weighbridge part of a delivery or withdrawal slip form, as typed. */
export interface VolumeForm {
  volumeMethod: VolumeMethod;
  length: string;
  width: string;
  height: string;
  emptyWeight: string;
  loadedWeight: string;
}

export const EMPTY_VOLUME: VolumeForm = {
  volumeMethod: "measure",
  length: "",
  width: "",
  height: "",
  emptyWeight: "",
  loadedWeight: "",
};

/** Typed text → the numbers the entry schemas take. */
export function volumeInput(v: VolumeForm) {
  return {
    volumeMethod: v.volumeMethod,
    length: optionalNumber(v.length),
    width: optionalNumber(v.width),
    height: optionalNumber(v.height),
    emptyWeight: optionalNumber(v.emptyWeight),
    loadedWeight: optionalNumber(v.loadedWeight),
  };
}

/**
 * A saved entry back into the form (for Edit). Entries saved before LxWxH / weighbridge
 * start empty: their old fields (e.g. L/W/H next to tonnes) didn't give the quantity.
 */
export function volumeFormOf(e: {
  volumeMethod?: VolumeMethod;
  length?: number | null;
  width?: number | null;
  height?: number | null;
  emptyWeight?: number;
  loadedWeight?: number;
}): VolumeForm {
  if (!e.volumeMethod) return EMPTY_VOLUME;
  return {
    volumeMethod: e.volumeMethod,
    length: numberText(e.length),
    width: numberText(e.width),
    height: numberText(e.height),
    emptyWeight: numberText(e.emptyWeight),
    loadedWeight: numberText(e.loadedWeight),
  };
}

/** The truck's body L × W × H from master data, by plate number. */
export function truckBody(trucks: Map<string, Truck>, plate: string) {
  const t = trucks.get(plateId(plate));
  return t?.bodyLength && t.bodyWidth && t.bodyHeight ? t : undefined;
}

/**
 * When the plate changes to a known truck, fill in its body dimensions, but only over blank
 * L/W/H or the previous truck's filled-in ones (never over a measurement typed by hand).
 * Dimensions filled in for a plate that no longer matches are cleared.
 */
export function withTruckBody(
  v: VolumeForm,
  trucks: Map<string, Truck>,
  previousPlate: string,
  plate: string,
): VolumeForm {
  const before = truckBody(trucks, previousPlate);
  const blank = !v.length && !v.width && !v.height;
  const filled =
    !!before &&
    v.length === String(before.bodyLength) &&
    v.width === String(before.bodyWidth) &&
    v.height === String(before.bodyHeight);
  if (!blank && !filled) return v;
  const t = truckBody(trucks, plate);
  if (t) return { ...v, length: String(t.bodyLength), width: String(t.bodyWidth), height: String(t.bodyHeight) };
  return filled ? { ...v, length: "", width: "", height: "" } : v;
}

export function VolumeFields({
  name,
  value,
  onChange,
  material,
  plateNumber,
  trucks,
  recordedQuantity,
}: {
  name: string;
  /** Editing an entry saved before LxWxH / weighbridge: the cu.m it was saved with. */
  recordedQuantity?: number | null;
  value: VolumeForm;
  onChange: (value: VolumeForm) => void;
  material: Material | undefined;
  plateNumber: string;
  trucks: Map<string, Truck>;
}) {
  const set = (field: keyof VolumeForm) => (text: string) => onChange({ ...value, [field]: text });
  const result = volumeOf(volumeInput(value), material);
  const empty = optionalNumber(value.emptyWeight);
  const loaded = optionalNumber(value.loadedWeight);
  const net = empty !== null && loaded !== null ? roundQty(loaded - empty) : null;
  const body = truckBody(trucks, plateNumber);
  const noUnitWeight = !material?.unitWeight;

  return (
    <fieldset className="space-y-3 rounded-md border border-slate-200 p-3 sm:col-span-2 lg:col-span-4">
      <legend className="px-1 text-sm font-medium text-slate-700">Volume</legend>
      {recordedQuantity != null && (
        <p className="rounded bg-amber-50 px-2 py-1 text-sm text-amber-800">
          This entry was saved as {formatQty(recordedQuantity)} cu.m before LxWxH / weighbridge. Enter how it was
          measured; the volume below replaces it.
        </p>
      )}
      <div role="radiogroup" aria-label="Volume by" className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-medium text-slate-700">Measured by:</span>
        {VOLUME_METHODS.map((how) => {
          const off = how === "weighbridge" && noUnitWeight && !!material;
          return (
            <label key={how} className={`flex items-center gap-1.5 ${off ? "text-slate-400" : ""}`}>
              <input
                type="radio"
                name={name}
                checked={value.volumeMethod === how}
                disabled={off}
                onChange={() => onChange({ ...value, volumeMethod: how })}
              />
              {VOLUME_METHOD_LABELS[how]}
              {off && <span className="text-xs">(no unit weight)</span>}
            </label>
          );
        })}
      </div>

      {value.volumeMethod === "measure" ? (
        <div className="grid gap-3 sm:grid-cols-4">
          <TextField
            label="Length (m)"
            inputMode="decimal"
            value={value.length}
            onChange={(e) => set("length")(e.target.value)}
            required
          />
          <TextField
            label="Width (m)"
            inputMode="decimal"
            value={value.width}
            onChange={(e) => set("width")(e.target.value)}
            required
          />
          <TextField
            label="Height (m)"
            inputMode="decimal"
            value={value.height}
            onChange={(e) => set("height")(e.target.value)}
            required
          />
          <TextField
            label="Volume (cu.m)"
            value={result ? formatQty(result.quantity) : ""}
            placeholder="L × W × H"
            readOnly
            hint={
              body
                ? `Truck ${body.plateNumber}: ${body.bodyLength} × ${body.bodyWidth} × ${body.bodyHeight} m`
                : "L × W × H"
            }
          />
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-4">
          <TextField
            label="Weight of empty truck (t)"
            inputMode="decimal"
            value={value.emptyWeight}
            onChange={(e) => set("emptyWeight")(e.target.value)}
            required
          />
          <TextField
            label="Weight with load (t)"
            inputMode="decimal"
            value={value.loadedWeight}
            onChange={(e) => set("loadedWeight")(e.target.value)}
            required
          />
          <TextField
            label="Net weight (t)"
            value={net !== null ? formatQty(net) : ""}
            placeholder="Loaded − empty"
            readOnly
            hint="Loaded − empty truck"
          />
          <TextField
            label="Volume (cu.m)"
            value={result ? formatQty(result.quantity) : ""}
            placeholder="Net ÷ unit weight"
            readOnly
            hint={material?.unitWeight ? `Net ÷ ${material.unitWeight} t per cu.m` : "Choose the material"}
          />
        </div>
      )}
    </fieldset>
  );
}
