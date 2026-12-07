"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Alert, Button, Checkbox, TextField } from "@/components/ui";
import { validateForm } from "@/lib/master/form";
import { suggestCode } from "@/lib/master/schemas";
import type { z } from "zod";

export interface PartyFields {
  code: string;
  name: string;
  contactPerson: string;
  phone: string;
  address: string;
  active: boolean;
}

export function FormErrors({ errors }: { errors: string[] }) {
  if (errors.length === 0) return null;
  return (
    <Alert tone="error">
      <ul className="list-disc pl-4">
        {errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </Alert>
  );
}

/**
 * Form for suppliers, haulers and customers: code, name and contact details, plus optional
 * extra fields. The code is suggested from the name and can't change after creation.
 */
export function PartyForm<T extends PartyFields>({
  schema,
  initial,
  isNew,
  existingCodes,
  label,
  extraFields,
  extraValues,
  onSubmit,
  onCancel,
}: {
  schema: z.ZodType<T>;
  initial: PartyFields;
  isNew: boolean;
  existingCodes: string[];
  label: string;
  extraFields?: ReactNode;
  /** Values of the extra fields, merged in before validation. */
  extraValues?: Record<string, unknown>;
  onSubmit: (record: T) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [codeTouched, setCodeTouched] = useState(!isNew);
  const [errors, setErrors] = useState<string[]>([]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const result = validateForm(schema, { ...form, ...extraValues });
    if (!result.ok) {
      setErrors(result.errors);
      return;
    }
    if (isNew && existingCodes.includes(result.value.code)) {
      setErrors([`A ${label} with code ${result.value.code} already exists.`]);
      return;
    }
    onSubmit(result.value);
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <FormErrors errors={errors} />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Name"
          value={form.name}
          required
          className="col-span-2"
          onChange={(e) => {
            const name = e.target.value;
            setForm((f) => ({ ...f, name, code: codeTouched ? f.code : suggestCode(name) }));
          }}
        />
        <TextField
          label="Code"
          value={form.code}
          required
          disabled={!isNew}
          hint={isNew ? "Short id, suggested from the name" : "Codes can't be changed."}
          onChange={(e) => {
            setCodeTouched(true);
            setForm((f) => ({ ...f, code: e.target.value.toUpperCase() }));
          }}
        />
        <TextField
          label="Contact person"
          value={form.contactPerson}
          onChange={(e) => setForm((f) => ({ ...f, contactPerson: e.target.value }))}
        />
        <TextField
          label="Phone"
          value={form.phone}
          onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))}
        />
        <TextField
          label="Address"
          value={form.address}
          onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))}
        />
        {extraFields}
      </div>
      <Checkbox
        label="Active"
        checked={form.active}
        onChange={(e) => setForm((f) => ({ ...f, active: e.target.checked }))}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}

export const EMPTY_PARTY: PartyFields = { code: "", name: "", contactPerson: "", phone: "", address: "", active: true };
