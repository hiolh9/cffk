/** Malaysia business-date helpers (Asia/Kuala_Lumpur, UTC+08:00). */
export function parseMalaysiaBusinessDate(value: string | Date | number): Date {
  if (typeof value === "string") {
    const raw = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      const parsed = new Date(`${raw}T00:00:00+08:00`);
      if (Number.isNaN(parsed.getTime())) throw new Error("DATE_INVALID");
      return parsed;
    }
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) throw new Error("DATE_INVALID");
    return parsed;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error("DATE_INVALID");
  return parsed;
}

/** Start-inclusive / end-exclusive UTC instants for a Malaysia calendar month. */
export function malaysiaMonthBounds(year: number, month: number): { from: Date; to: Date } {
  if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error("YEAR_MONTH_INVALID");
  }
  // Malaysia midnight is 16:00 UTC on the preceding calendar day.
  return {
    from: new Date(Date.UTC(year, month - 1, 1, -8, 0, 0, 0)),
    to: new Date(Date.UTC(year, month, 1, -8, 0, 0, 0)),
  };
}
