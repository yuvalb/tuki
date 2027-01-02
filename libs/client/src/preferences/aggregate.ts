import type { LimitMeter, LimitSnapshot } from "@tuki/protocol";

export const ranges = ["24h", "7d", "30d", "90d"] as const;
export type Range = (typeof ranges)[number];
const hour = 3_600_000;

export function period(range: Range, now: number) {
  const count = parseInt(range, 10);
  const hourly = range === "24h";
  const dates = Array.from({ length: count }, (_, index) => {
    if (hourly) return new Date(Math.floor(now / hour) * hour - (count - index - 1) * hour);
    const day = new Date(now);
    day.setDate(day.getDate() + index - count + 1);
    day.setHours(0, 0, 0, 0);
    return day;
  });
  const start = +dates[0]!;
  const index = (time: number) => {
    if (hourly) return Math.min(count - 1, Math.floor((time - start) / hour));
    const date = new Date(time);
    date.setHours(0, 0, 0, 0);
    // A calendar day can have 23 or 25 hours.
    return Math.round((+date - start) / (24 * hour));
  };
  return { dates, start, index };
}

// Each snapshot replaces all the meters for this account, including missing values.
export function readings(records: LimitSnapshot[], meter: LimitMeter, range: Range, now: number) {
  const { dates, start, index } = period(range, now);
  const bins = dates.map((date) => ({ date, value: null as number | null }));
  for (const record of records) {
    if (record.time < start || record.time > now) continue;
    const current = record.meters.find((m) => m.pool === meter.pool && m.id === meter.id);
    bins[index(record.time)]!.value = current?.percent ?? null;
  }
  return bins;
}
