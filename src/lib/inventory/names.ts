import type { Masters } from "../ledger/data";
import type { MurNames } from "./mur";

/** Code → name lookups the MUR and the stock card print. */
export function namesFrom(masters: Masters): MurNames {
  const names = <T extends { name: string }>(map: Map<string, T>) => new Map([...map].map(([k, v]) => [k, v.name]));
  return {
    suppliers: names(masters.suppliers),
    operators: names(masters.operators),
    haulers: names(masters.haulers),
    mixes: names(masters.mixes),
    requestingUnits: names(masters.requestingUnits),
  };
}
