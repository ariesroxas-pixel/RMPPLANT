/**
 * Quantity conversions used across the plant (see docs/SCOPE.md §2–3).
 * Stock is kept in cubic meters (cu.m); tons are derived from each material's
 * unit weight (t per cu.m).
 */

export const QTY_DECIMALS = 3;

export function roundQty(value: number, decimals: number = QTY_DECIMALS): number {
  const factor = 10 ** decimals;
  return Math.round((value + Number.EPSILON * Math.sign(value)) * factor) / factor;
}

function assertNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a number of 0 or more (got ${value}).`);
  }
}

function assertPositive(name: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a number greater than 0 (got ${value}).`);
  }
}

/** Loader bucket form: number of buckets × bucket capacity (cu.m per bucket). */
export function bucketsToCubicMeters(buckets: number, bucketCapacity: number): number {
  assertNonNegative("Number of buckets", buckets);
  assertPositive("Bucket capacity", bucketCapacity);
  return roundQty(buckets * bucketCapacity);
}

export function cubicMetersToTons(cubicMeters: number, unitWeight: number): number {
  assertNonNegative("Quantity (cu.m)", cubicMeters);
  assertPositive("Unit weight", unitWeight);
  return roundQty(cubicMeters * unitWeight);
}

export function tonsToCubicMeters(tons: number, unitWeight: number): number {
  assertNonNegative("Weight (tons)", tons);
  assertPositive("Unit weight", unitWeight);
  return roundQty(tons / unitWeight);
}

export type HaulBasis = "weighbridge" | "truck-volume";

export interface HaulQuantity {
  /** Quantity used for stock and billing. */
  cubicMeters: number;
  basis: HaulBasis;
  /** Truck body volume, kept for the volume-vs-weighbridge variance report. */
  truckVolume: number;
  /** cubicMeters − truckVolume (0 when no weighbridge ticket). */
  variance: number;
}

/**
 * Hauling quantity rule (decision 17): a weighbridge weight, when entered,
 * replaces the truck body volume; otherwise the truck body volume is used.
 */
export function haulQuantity(params: {
  truckBodyVolume: number;
  unitWeight: number;
  weighbridgeTons?: number | null;
}): HaulQuantity {
  const { truckBodyVolume, unitWeight, weighbridgeTons } = params;
  assertPositive("Truck body volume", truckBodyVolume);

  if (weighbridgeTons === undefined || weighbridgeTons === null) {
    return { cubicMeters: truckBodyVolume, basis: "truck-volume", truckVolume: truckBodyVolume, variance: 0 };
  }

  const cubicMeters = tonsToCubicMeters(weighbridgeTons, unitWeight);
  return {
    cubicMeters,
    basis: "weighbridge",
    truckVolume: truckBodyVolume,
    variance: roundQty(cubicMeters - truckBodyVolume),
  };
}
