export function currentDateInTimeZone(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string => {
    const part = parts.find((candidate) => candidate.type === type)?.value;
    if (!part) {
      throw new Error(`Could not calculate the current date in ${timeZone}.`);
    }
    return part;
  };
  return `${value("year")}-${value("month")}-${value("day")}`;
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function syncDateRange(
  now: Date,
  { timeZone, includeToday, daysAhead }: { timeZone: string; includeToday: boolean; daysAhead: number },
): { oldest: string; newest: string } {
  const today = currentDateInTimeZone(now, timeZone);
  return {
    oldest: includeToday ? today : addDays(today, 1),
    newest: addDays(today, daysAhead),
  };
}

