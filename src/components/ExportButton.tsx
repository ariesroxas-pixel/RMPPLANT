"use client";

import { useState } from "react";
import { Button } from "@/components/ui";
import { buildTableWorkbook, type ExportSheet } from "@/lib/billing/excelExport";
import { friendlyError } from "@/lib/format";
import { downloadFile } from "@/lib/master/excel";

/** "Export to Excel" for a simple report table. */
export function ExportButton({
  sheet,
  fileName,
  disabled,
}: {
  sheet: () => ExportSheet;
  fileName: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      variant="secondary"
      disabled={disabled || busy}
      onClick={async () => {
        setBusy(true);
        try {
          downloadFile(await buildTableWorkbook(sheet()), fileName);
        } catch (err) {
          window.alert(`Export failed: ${friendlyError(err)}`);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? "Exporting…" : "Export to Excel"}
    </Button>
  );
}
