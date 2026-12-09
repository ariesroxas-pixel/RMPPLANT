"use client";

import { useState } from "react";
import { useCurrentUser } from "@/components/AuthProvider";
import { MaterialForm } from "@/components/master/MaterialForm";
import { Button, Dialog } from "@/components/ui";
import type { Material } from "@/lib/master/schemas";

/**
 * "Add item": adds a material (e.g. a raw material such as Boulders or RCA) to master data
 * without leaving the page. Only users who may manage materials see the button.
 */
export function AddItemButton({
  existingCodes,
  type = "raw",
  label = "Add item",
  onSaved,
}: {
  existingCodes: string[];
  type?: Material["type"];
  label?: string;
  onSaved?: (message: string) => void;
}) {
  const { can } = useCurrentUser();
  const [open, setOpen] = useState(false);
  if (!can("manageMaterials")) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} title={type === "raw" ? "Add raw material" : "Add item"} onClose={() => setOpen(false)}>
        <MaterialForm
          material={null}
          existingCodes={existingCodes}
          standardCost={undefined}
          priceOnly={false}
          canSeeCosts={can("viewCosts")}
          defaultType={type}
          onCancel={() => setOpen(false)}
          onSaved={(message) => {
            setOpen(false);
            onSaved?.(message);
          }}
        />
      </Dialog>
    </>
  );
}
