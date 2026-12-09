/* eslint-disable @next/next/no-img-element -- static export: next/image optimisation is not available */

export const APP_NAME = "IM Bigben";
export const APP_TAGLINE = "Raw Material Plant Inventory Management System";

/** The Big Ben logo (transparent PNG, red). */
export function BigBenLogo({ className = "h-12 w-auto" }: { className?: string }) {
  return <img src="/bigben-logo.png" alt="Big Ben" className={className} width={208} height={69} />;
}
