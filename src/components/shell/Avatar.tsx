const COLORS = ["bg-brand-700", "bg-amber-600", "bg-brand-500", "bg-amber-700", "bg-brand-900", "bg-brand-600"];

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "?";
  const last = parts.length > 1 ? parts[parts.length - 1][0] : "";
  return (first + last).toUpperCase();
}

function colorFor(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0;
  return COLORS[Math.abs(h) % COLORS.length];
}

/** A round badge with the person's initials, in a colour that stays the same for the same name. */
export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const dims = size === "sm" ? "h-9 w-9 text-xs" : "h-11 w-11 text-sm";
  return (
    <span
      aria-hidden
      className={`${dims} ${colorFor(name)} inline-flex shrink-0 items-center justify-center rounded-full font-bold text-white`}
    >
      {initials(name)}
    </span>
  );
}
