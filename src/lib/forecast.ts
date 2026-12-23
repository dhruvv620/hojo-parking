/** The maths behind Reports > Trends and Reports > Forecast. Days and months are Phoenix time (UTC-7 all year). */

export type HistoryRow = { booking_site: string | null; arrival_at: string; days: number; location?: string | null; lot?: string | null };
/** A car here now, or a reservation that hasn't arrived. */
export type LiveRow = { status: string; arrival_at: string; checkout_at: string; location: string | null; lot: string | null; flag?: string | null };

const DAY = 86_400_000;
const PHX = 7 * 3_600_000;
export const NOT_RECORDED = "Not recorded";
export const OTHER = "Other websites";

/** Day number since 1970 in Phoenix. */
export const dayNo = (ms: number) => Math.floor((ms - PHX) / DAY);
const weekday = (day: number) => (day + 4) % 7; // 1970-01-01 was a Thursday; 0 = Sunday
/** Months since year 0 in Phoenix. */
export const monthNo = (ms: number) => { const d = new Date(ms - PHX); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
const firstDay = (m: number) => Date.UTC(Math.floor(m / 12), m % 12, 1) / DAY;
export const monthLabel = (m: number, long = false) =>
  new Date(Date.UTC(Math.floor(m / 12), m % 12, 1)).toLocaleDateString("en-US", { month: long ? "long" : "short", timeZone: "UTC" });
export const monthYear = (m: number) => `${monthLabel(m)} ${Math.floor(m / 12)}`;
export const dayLabel = (day: number, o: Intl.DateTimeFormatOptions) => new Date(day * DAY).toLocaleDateString("en-US", { ...o, timeZone: "UTC" });

const isLot1 = (r: { location?: string | null; lot?: string | null }) => r.lot === "lot1" || (!r.lot && r.location === "inside");
const siteOf = (r: HistoryRow) => (!r.booking_site || r.booking_site === "Unknown" ? NOT_RECORDED : r.booking_site);

/** Arrivals per weekday over the last 8 weeks (or since the first car, if that is shorter). Today is left out: it isn't over. */
function rates(rows: HistoryRow[], start: number, today: number) {
  const from = Math.max(start, today - 56);
  const seen = Array(7).fill(0) as number[], cars = Array(7).fill(0) as number[];
  const daily = new Map<number, number>();
  for (let d = from; d < today; d++) { seen[weekday(d)]++; daily.set(d, 0); }
  for (const r of rows) {
    const d = dayNo(Date.parse(r.arrival_at));
    if (daily.has(d)) { cars[weekday(d)]++; daily.set(d, daily.get(d)! + 1); }
  }
  const byDay = cars.map((c, i) => (seen[i] ? c / seen[i] : 0));
  // how much days differ from what is normal for that weekday (1 = like pure chance)
  let v = 0, m = 0;
  for (const [d, n] of daily) { v += (n - byDay[weekday(d)]) ** 2; m += byDay[weekday(d)]; }
  return { byDay, days: today - from, spread: Math.max(1, m ? v / m : 1) };
}

export type Expected = { value: number; low: number; high: number };

export function analyse(all: HistoryRow[], live: LiveRow[], now: number, capacity: number) {
  const rows = all.filter((r) => Date.parse(r.arrival_at) <= now);
  const today = dayNo(now), cur = monthNo(now);

  // ---- cars per month and site ----
  const count = new Map<number, number>();
  for (const r of rows) { const m = monthNo(Date.parse(r.arrival_at)); count.set(m, (count.get(m) ?? 0) + 1); }
  // a stray backfilled car long ago is not the start of the business: skip leading months with under 5 cars
  let first = count.size ? Math.min(...count.keys()) : cur;
  while (first < cur && (count.get(first) ?? 0) < 5) first++;
  const firstCar = rows.reduce((a, r) => { const d = dayNo(Date.parse(r.arrival_at)); return d >= firstDay(first) ? Math.min(a, d) : a; }, today);

  const months: { m: number; total: number; sites: Map<string, number>; full: boolean }[] = [];
  for (let m = first; m <= cur; m++) {
    // the first month only counts as a whole month if cars were being added from its first days
    months.push({ m, total: 0, sites: new Map(), full: m < cur && (m > first || firstCar - firstDay(m) <= 3) });
  }
  for (const r of rows) {
    const x = months[monthNo(Date.parse(r.arrival_at)) - first];
    if (!x) continue;
    x.total++;
    x.sites.set(siteOf(r), (x.sites.get(siteOf(r)) ?? 0) + 1);
  }
  const full = months.filter((x) => x.full);
  const last = full.at(-1) ?? null, before = full.at(-2) ?? null;

  // ---- this month ----
  const rate = rates(rows, firstCar, today);
  const hourNow = (now - PHX) % DAY;
  const recent = rows.filter((r) => dayNo(Date.parse(r.arrival_at)) >= today - 56);
  // share of a normal day's arrivals that come after this time of day
  const restOfToday = recent.length ? recent.filter((r) => (Date.parse(r.arrival_at) - PHX) % DAY > hourNow).length / recent.length : 0;
  const enoughDays = rate.days >= 14 && rows.length > 0;
  const soFar = months.at(-1)!.total;
  let rest = rate.byDay[weekday(today)] * restOfToday;
  for (let d = today + 1; d < firstDay(cur + 1); d++) rest += rate.byDay[weekday(d)];
  const wide = 1.28 * Math.sqrt(rest * rate.spread); // 8 times out of 10
  const thisMonth: Expected | null = enoughDays
    ? { value: Math.round(soFar + rest), low: Math.max(soFar, Math.round(soFar + rest - wide)), high: Math.round(soFar + rest + wide) }
    : null;

  // ---- next 3 months: the straight-line growth of the last 6 whole months, slowing down a little each month ----
  let next: (Expected & { m: number })[] | null = null;
  if (full.length >= 3 && thisMonth) {
    const f = full.slice(-6), n = f.length;
    const mx = (n - 1) / 2, my = f.reduce((a, x) => a + x.total, 0) / n;
    let slope = f.reduce((a, x, i) => a + (i - mx) * (x.total - my), 0) / f.reduce((a, _, i) => a + (i - mx) ** 2, 0);
    const err = Math.sqrt(f.reduce((a, x, i) => a + (x.total - my - slope * (i - mx)) ** 2, 0) / Math.max(1, n - 2));
    slope = Math.max(-0.25 * thisMonth.value, Math.min(0.25 * thisMonth.value, slope));
    let v = thisMonth.value, step = slope;
    next = [1, 2, 3].map((k) => {
      step *= 0.85; v = Math.max(0, v + step);
      const w = 1.28 * Math.max(err, Math.sqrt(v * rate.spread)) * Math.sqrt(k + 1);
      return { m: cur + k, value: Math.round(v), low: Math.max(0, Math.round(v - w)), high: Math.round(v + w) };
    });
  }

  // ---- next month by site: the split of the last 60 days ----
  let nextSites: { name: string; cars: number }[] = [];
  if (next) {
    const mix = new Map<string, number>(); let n = 0;
    for (const r of rows) if (dayNo(Date.parse(r.arrival_at)) > today - 60) { mix.set(siteOf(r), (mix.get(siteOf(r)) ?? 0) + 1); n++; }
    const parts = [...mix].map(([name, c]) => { const x = (c / n) * next![0].value; return { name, cars: Math.floor(x), left: x % 1 }; });
    let missing = next[0].value - parts.reduce((a, p) => a + p.cars, 0);
    for (const p of [...parts].sort((a, b) => b.left - a.left)) if (missing-- > 0) p.cars++;
    nextSites = parts.map(({ name, cars }) => ({ name, cars })).sort((a, b) => b.cars - a.cars);
  }

  // ---- Lot 1 each evening (8 pm) for 14 days ----
  const l1 = rows.filter(isLot1);
  const l1Rate = rates(l1, firstCar, today);
  const stays = l1.filter((r) => dayNo(Date.parse(r.arrival_at)) >= today - 56).map((r) => r.days);
  const stillHere = (k: number) => (stays.length ? stays.filter((d) => d > k).length / stays.length : 0);
  const known = live.filter((r) => isLot1(r) && (r.status === "parked" ? !!r.flag || Date.parse(r.checkout_at) > now
    : r.status === "reserved" && dayNo(Date.parse(r.arrival_at)) >= today));
  const booked = (d: number) => known.filter((r) => r.status === "reserved" && dayNo(Date.parse(r.arrival_at)) === d).length;
  const lot1 = Array.from({ length: 14 }, (_, i) => {
    const day = today + i, at = Math.max(now, day * DAY + PHX + 20 * 3_600_000);
    const here = known.filter((r) => (r.status === "parked" || Date.parse(r.arrival_at) <= at) && (!!r.flag || Date.parse(r.checkout_at) > at)).length; // a flagged car stays until it is checked out
    let extra = 0;
    // reservations are part of a normal day's cars, so only the cars beyond them are added
    for (let k = 0; k <= i; k++) extra += Math.max(0, l1Rate.byDay[weekday(day - k)] * (k === i ? restOfToday : 1) - booked(day - k)) * stillHere(k);
    return { day, known: here, extra: enoughDays ? Math.round(extra) : 0 };
  });
  const fullest = lot1.reduce((a, d) => (d.known + d.extra > a.known + a.extra ? d : a));
  const reservations = live.filter((r) => r.status === "reserved" && dayNo(Date.parse(r.arrival_at)) >= today && dayNo(Date.parse(r.arrival_at)) < today + 14).length;

  // comparing sites between two months only makes sense when nearly every car in both has one
  const tracked = (x: { total: number; sites: Map<string, number> } | null) => !!x && x.total > 0 && (x.sites.get(NOT_RECORDED) ?? 0) / x.total <= 0.2;

  return {
    months, full, last, before, cur, soFar, thisMonth, next, nextSites, lot1, fullest, reservations, enoughDays, capacity,
    growth: last && before && before.total ? Math.round(((last.total - before.total) / before.total) * 100) : null,
    avgGrowth: full.length >= 3 && full[0].total ? Math.round(((last!.total / full[0].total) ** (1 / (full.length - 1)) - 1) * 100) : null,
    best: full.length ? full.reduce((a, x) => (x.total > a.total ? x : a)) : null,
    weekdays: rate.byDay, rateDays: rate.days,
    sitesComparable: tracked(last) && tracked(before), lastTracked: tracked(last),
  };
}
export type Analysis = ReturnType<typeof analyse>;

/** The usual sites always keep the same colour (slot 1-6); a busy new site takes the slot of a usual one that isn't shown. */
const USUAL = ["Rightway Parking", "Airport Parking Reservations", "Way.com", "SpotHero", "Global Airport Parking", "Front Desk"];
export function siteColors(names: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const n of names) if (USUAL.includes(n)) out.set(n, `var(--viz-${USUAL.indexOf(n) + 1})`);
  const free = USUAL.map((_, i) => `var(--viz-${i + 1})`).filter((c) => ![...out.values()].includes(c));
  for (const n of names) if (!out.has(n)) out.set(n, free.shift() ?? "var(--viz-7)");
  return out;
}
