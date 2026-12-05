/** Incident dates are days in the metropolitan area (ADR 0013). */
const metropolitanTimeZone = "America/Mexico_City";

/** Today in the metropolitan area, as YYYY-MM-DD. */
export function today(): string {
  // The Canadian English format is YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: metropolitanTimeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
