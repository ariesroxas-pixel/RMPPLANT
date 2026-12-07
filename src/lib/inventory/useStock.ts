"use client";

import { useMemo } from "react";
import {
  addMonths,
  applyEntries,
  lastClosedInSequence,
  monthStart,
  negativeStock,
  type Balances,
  type Month,
} from "./balances";
import { useFirstActivityMonth, useLedgerSince, usePeriods, type LedgerRow, type PeriodDoc } from "./data";

export interface StockState {
  ready: boolean;
  error: string | null;
  periods: PeriodDoc[];
  firstActivityMonth: Month | null;
  /** Latest month closed in sequence; its balances are the starting point. */
  lastClosed: Month | null;
  /** Entries after the last closed month, including ones not yet synced. */
  rows: LedgerRow[];
  balances: Balances;
  negative: ReturnType<typeof negativeStock>;
}

/**
 * Current stock = last closed month's balances + every entry dated after it.
 * Closing months keeps the number of entries read (and Spark-plan reads) small.
 */
export function useStock(): StockState {
  const { periods, error: periodsError } = usePeriods();
  const firstActivityMonth = useFirstActivityMonth();
  const lastClosed =
    periods && firstActivityMonth !== undefined ? lastClosedInSequence(firstActivityMonth, periods) : null;
  const ready0 = periods !== null && firstActivityMonth !== undefined;
  const fromDate = lastClosed ? monthStart(addMonths(lastClosed, 1)) : null;
  const { rows, error } = useLedgerSince(fromDate, ready0);

  return useMemo(() => {
    const start: Balances = (lastClosed && periods?.find((p) => p.month === lastClosed)?.balances) || {};
    const list = rows ?? [];
    return {
      ready: ready0 && rows !== null,
      error: periodsError ?? error,
      periods: periods ?? [],
      firstActivityMonth: firstActivityMonth ?? null,
      lastClosed,
      rows: list,
      balances: applyEntries(start, list),
      negative: negativeStock(start, list),
    };
  }, [ready0, rows, periods, periodsError, error, firstActivityMonth, lastClosed]);
}
