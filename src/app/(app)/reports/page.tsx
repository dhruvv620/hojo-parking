"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ChartColumn, ChevronDown, ChevronUp, Download, GitMerge, LayoutGrid, LoaderCircle, Minus } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { csvRow } from "@/lib/csv";
import { useBookingSites, type BookingSite } from "@/lib/useBookingSites";
import { siteKey } from "@/components/SiteInput";
import { useToast } from "@/components/Toast";
import { withFlags } from "@/lib/flags";
import { LOT_CAPACITY } from "@/lib/config";
import { analyse, siteColors, type Analysis, type LiveRow } from "@/lib/forecast";
import { Forecast, Trends } from "./Growth";

type Row = { id: string; booking_site: string | null; arrival_at: string; days: number; lot?: string | null; location?: string | null };
type TabId = "overview" | "trends" | "forecast";
type PeriodId = "7d" | "30d" | "month" | "year" | "all";

const PERIODS: { id: PeriodId; label: string; short: string }[] = [
  { id: "7d", label: "7 days", short: "7d" },
  { id: "30d", label: "30 days", short: "30d" },
  { id: "month", label: "This month", short: "Month" },
  { id: "year", label: "This year", short: "Year" },
  { id: "all", label: "All time", short: "All" },
];
const NOT_RECORDED = "Not recorded";
const FRONT_DESK = "Front Desk";
const UNKNOWN = "Unknown";
const BAR = "#257de0";
const BAR_HOVER = "#1757ac";
const DAY = 86_400_000;

const fmtDate = (d: Date, year = false) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });

function periodRange(id: PeriodId, now: Date): { from: Date | null; prevFrom: Date | null; prevTo: Date | null; vs: string } {
  const n = now.getTime();
  if (id === "7d" || id === "30d") {
    const d = id === "7d" ? 7 : 30;
    return { from: new Date(n - d * DAY), prevFrom: new Date(n - 2 * d * DAY), prevTo: new Date(n - d * DAY), vs: `vs the ${d} days before` };
  }
  if (id === "month") {
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    const prevFrom = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevTo = new Date(prevFrom.getTime() + (n - from.getTime()));
    return { from, prevFrom, prevTo, vs: `vs same days in ${prevFrom.toLocaleDateString("en-US", { month: "short" })}` };
  }
  if (id === "year") {
    const from = new Date(now.getFullYear(), 0, 1);
    const prevFrom = new Date(now.getFullYear() - 1, 0, 1);
    const prevTo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate(), now.getHours(), now.getMinutes());
    return { from, prevFrom, prevTo, vs: "vs same days last year" };
  }
  return { from: null, prevFrom: null, prevTo: null, vs: "" };
}

/** Every checked-in car (parked or left) that arrived in [from, to). Cars nobody checked in aren't bookings, so they are left out. */
async function fetchCars(from: Date | null, to: Date): Promise<Row[]> {
  const all: Row[] = [];
  for (let start = 0; start < 50_000; start += 1000) {
    const carsQuery = () => {
      const q = supabaseBrowser().from("parking_records").select("id, booking_site, arrival_at, days, lot, location")
        .in("status", ["parked", "checked_out"]).lt("arrival_at", to.toISOString());
      return from ? q.gte("arrival_at", from.toISOString()) : q;
    };
    const { data, error } = await withFlags((flags) => (flags ? carsQuery().or("flag.is.null,flag.neq.unregistered") : carsQuery())
      .order("arrival_at").order("id").range(start, start + 999));
    if (error) {
      // before update 17 there is no booking_site column: count every car as not recorded
      if (/booking_site/.test(error.message)) {
        let q2 = supabaseBrowser().from("parking_records").select("id, arrival_at, days, lot, location")
          .in("status", ["parked", "checked_out"]).lt("arrival_at", to.toISOString());
        if (from) q2 = q2.gte("arrival_at", from.toISOString());
        const r2 = await q2.order("arrival_at").order("id").range(start, start + 999);
        if (r2.error) throw new Error(r2.error.message);
        const rows = ((r2.data ?? []) as Omit<Row, "booking_site">[]).map((r) => ({ ...r, booking_site: null }));
        all.push(...rows);
        if (rows.length < 1000) break;
        continue;
      }
      throw new Error(error.message);
    }
    all.push(...((data ?? []) as Row[]));
    if (!data || data.length < 1000) break;
  }
  return all;
}

/** Cars here now and reservations, for the Lot 1 forecast. */
async function fetchLive(): Promise<LiveRow[]> {
  const all: LiveRow[] = [];
  for (let start = 0; ; start += 1000) {
    const { data, error } = await withFlags((flags) => {
      const q = supabaseBrowser().from("parking_records").select(flags ? "id, status, arrival_at, checkout_at, location, lot, flag" : "id, status, arrival_at, checkout_at, location, lot")
        .in("status", ["parked", "reserved"]);
      const soon = new Date().toISOString();
      return (flags ? q.or(`checkout_at.gte.${soon},flag.not.is.null`) : q.gte("checkout_at", soon)).order("arrival_at").order("id").range(start, start + 999);
    });
    if (error) throw new Error(error.message);
    all.push(...((data ?? []) as unknown as LiveRow[]));
    if (!data || data.length < 1000) return all;
  }
}

type Group = { name: string; cars: number; days: number; last: string | null; prev: number };

function group(rows: Row[], prevRows: Row[] | null): Group[] {
  const m = new Map<string, Group>();
  const get = (name: string) => {
    let g = m.get(name);
    if (!g) { g = { name, cars: 0, days: 0, last: null, prev: 0 }; m.set(name, g); }
    return g;
  };
  for (const r of rows) {
    const g = get(r.booking_site || NOT_RECORDED);
    g.cars++;
    g.days += r.days;
    if (!g.last || r.arrival_at > g.last) g.last = r.arrival_at;
  }
  for (const r of prevRows ?? []) {
    const name = r.booking_site || NOT_RECORDED;
    if (m.has(name)) m.get(name)!.prev++;
  }
  return [...m.values()].sort((a, b) => (a.name === NOT_RECORDED ? 1 : b.name === NOT_RECORDED ? -1 : b.cars - a.cars || a.name.localeCompare(b.name)));
}

function lastBooking(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (d >= today) return `Today, ${t}`;
  if (d.getTime() >= today.getTime() - DAY) return "Yesterday";
  return fmtDate(d, d.getFullYear() !== today.getFullYear());
}

/** Small edit distance, for spotting "rightway prking" next to "Rightway Parking". */
function distance(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
function lookalike(name: string, known: BookingSite[]) {
  const k = siteKey(name);
  let best: { name: string; d: number } | null = null;
  for (const s of known) {
    const sk = siteKey(s.name);
    const d = sk.length >= 4 && (sk.includes(k) || k.includes(sk)) && k.length >= 4 ? 1 : distance(k, sk);
    if (d <= Math.max(2, Math.floor(sk.length / 6)) && (!best || d < best.d)) best = { name: s.name, d };
  }
  return best?.name ?? null;
}

export default function ReportsPage() {
  const push = useToast();
  const [period, setPeriod] = useState<PeriodId>("month");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [prevRows, setPrevRows] = useState<Row[] | null>(null);
  const [weekRows, setWeekRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const sites = useBookingSites();
  const [tab, setTab] = useState<TabId>("overview");
  const [growth, setGrowth] = useState<Analysis | null>(null);
  const [growthError, setGrowthError] = useState<string | null>(null);

  // Trends and Forecast read every car once, the first time one of them is opened (and again after names are moved)
  useEffect(() => {
    if (tab === "overview" || growth) return;
    let gone = false;
    setGrowthError(null);
    const n = new Date();
    Promise.all([fetchCars(null, n), fetchLive()])
      .then(([all, live]) => { if (!gone) setGrowth(analyse(all, live, n.getTime(), LOT_CAPACITY)); })
      .catch((e) => { if (!gone) setGrowthError(e instanceof Error ? e.message : String(e)); });
    return () => { gone = true; };
  }, [tab, growth]);

  const range = useMemo(() => periodRange(period, now), [period, now]);

  const load = useCallback(async () => {
    setError(null);
    setRows(null);
    try {
      const n = new Date();
      setNow(n);
      const r = periodRange(period, n);
      const [cur, prev, weeks] = await Promise.all([
        fetchCars(r.from, n),
        r.prevFrom && r.prevTo ? fetchCars(r.prevFrom, r.prevTo) : Promise.resolve(null),
        fetchCars(new Date(n.getTime() - 56 * DAY), n),
      ]);
      setRows(cur); setPrevRows(prev); setWeekRows(weeks);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [period]);
  useEffect(() => { load(); }, [load]);

  const groups = useMemo(() => (rows ? group(rows, prevRows) : []), [rows, prevRows]);
  const total = rows?.length ?? 0;
  const prevTotal = prevRows?.length ?? null;
  const recorded = groups.filter((g) => g.name !== NOT_RECORDED);
  const recordedCars = recorded.reduce((a, g) => a + g.cars, 0);
  const online = recorded.filter((g) => g.name !== FRONT_DESK && g.name !== "At the front desk" && g.name !== UNKNOWN).reduce((a, g) => a + g.cars, 0);
  const avgStay = total ? rows!.reduce((a, r) => a + r.days, 0) / total : 0;
  const top = recorded[0] ?? null;
  const notRecorded = groups.find((g) => g.name === NOT_RECORDED)?.cars ?? 0;

  // real sites staff can move cars to (Unknown last)
  const targets = sites.rows.filter((o) => o.approved && !o.hidden).map((o) => o.name).sort((a, b) => a.localeCompare(b));
  const review = sites.rows
    .filter((s) => !s.approved && !s.hidden && s.uses > 0)
    .map((s) => ({ ...s, like: lookalike(s.name, sites.rows.filter((o) => o.approved && !o.hidden && o.name !== s.name)) }));
  // guest form buttons: the chosen ones in their order, then the rest A-Z
  const hasMain = sites.rows.some((o) => o.main !== undefined);
  const buttonRows = sites.rows
    .filter((o) => o.approved && !o.hidden && siteKey(o.name) !== "unknown")
    .sort((a, b) => Number(!!b.main) - Number(!!a.main) || (a.sort ?? 999) - (b.sort ?? 999) || a.name.localeCompare(b.name));
  const [moveTo, setMoveTo] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  async function manage(action: "keep" | "merge" | "main_on" | "main_off", name: string, into?: string) {
    setBusy(name);
    const { data, error } = await supabaseBrowser().rpc("manage_booking_site", { p_action: action, p_name: name, p_into: into ?? null });
    setBusy(null);
    const res = data as { ok: boolean; error?: string } | null;
    if (error || !res?.ok) { push(error?.message ?? res?.error ?? "Could not save.", "error"); return; }
    push(action === "merge" ? `Cars moved to ${into}.` : action === "keep" ? `"${name}" added to the list.`
      : action === "main_on" ? `"${name}" is now a button on the guest form.` : `"${name}" moved to the guest form search.`);
    await sites.reload();
    if (action === "merge") { setGrowth(null); load(); }
  }

  function downloadCsv() {
    const head = ["Source", "Cars", "Share %", "Avg stay (days)", ...(prevTotal != null ? ["Before"] : []), "Last booking"];
    const lines = groups.map((g) => csvRow([g.name, g.cars, total ? Math.round((g.cars * 100) / total) : 0, g.cars ? (g.days / g.cars).toFixed(1) : "",
      ...(prevTotal != null ? [g.prev] : []), g.last ? new Date(g.last).toLocaleString("en-US") : ""]));
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `booking-sources-${period}-${now.toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="mx-auto max-w-6xl min-w-0 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-slate-400"><ChartColumn className="h-4 w-4" /><span className="text-[11px] font-extrabold uppercase tracking-wider">Reports</span></div>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight">{tab === "overview" ? "Booking sources" : tab === "trends" ? "Trends" : "Forecast"}</h1>
          <p className="text-sm text-slate-500">{tab === "overview" ? "Where guests booked their parking. Counts every car checked in during the period."
            : tab === "trends" ? "How parking is growing, month by month." : "What to expect next, based on your past cars and reservations."}</p>
        </div>
        {tab === "overview" && <button className="btn-secondary" onClick={downloadCsv} disabled={!rows || !total}><Download /> Download CSV</button>}
      </div>

      <div className="flex gap-6 border-b border-slate-200" role="tablist" aria-label="Report">
        {(["overview", "trends", "forecast"] as const).map((id) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-1 pb-2.5 text-sm font-bold capitalize transition ${tab === id ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500 hover:text-slate-900"}`}>{id}</button>
        ))}
      </div>

      {tab !== "overview" && (growthError ? (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">Could not load the numbers: {growthError}</p>
      ) : !growth ? (
        <div className="flex justify-center py-24"><LoaderCircle className="h-6 w-6 animate-spin text-slate-400" /></div>
      ) : tab === "trends" ? <Trends a={growth} /> : <Forecast a={growth} />)}

      {tab === "overview" && <>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex gap-0.5 rounded-xl bg-slate-200/70 p-1" role="radiogroup" aria-label="Time period">
          {PERIODS.map((p) => (
            <button key={p.id} role="radio" aria-checked={period === p.id} onClick={() => setPeriod(p.id)}
              className={`rounded-lg px-2.5 py-1.5 text-sm font-semibold transition sm:px-3 ${period === p.id ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`}>
              <span className="sm:hidden">{p.short}</span><span className="hidden sm:inline">{p.label}</span>
            </button>
          ))}
        </div>
        {range.from && (
          <span className="text-sm text-slate-500">{fmtDate(range.from, true)} to {fmtDate(now, true)}</span>
        )}
      </div>

      {error ? (
        <p className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">Could not load the numbers: {error}</p>
      ) : !rows ? (
        <div className="flex justify-center py-24"><LoaderCircle className="h-6 w-6 animate-spin text-slate-400" /></div>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <Tile label="Cars checked in" value={String(total)}
              sub={prevTotal != null ? <><Delta d={total - prevTotal} /> <span className="ml-1">{range.vs}</span></> : "Since the start"} />
            <Tile label="Top source" value={top ? <span className="block text-lg leading-snug sm:text-[22px]">{top.name}</span> : "None yet"}
              sub={top ? <><b className="text-slate-700">{top.cars} car{top.cars === 1 ? "" : "s"}</b> · {pct(top.cars, total)}% of all</> : "No booking sites recorded yet"} />
            <Tile label="Booked online" value={recordedCars ? `${pct(online, recordedCars)}%` : "–"}
              sub={recordedCars ? `${online} of ${recordedCars} · rest came to the desk` : "No booking sites recorded yet"} />
            <Tile label="Average stay" value={total ? `${avgStay.toFixed(1)} days` : "–"} sub="Per car in this period" />
          </div>

          {total === 0 ? (
            <div className="card p-10 text-center text-slate-500">No cars were checked in during this period.</div>
          ) : (
            <>
              <div className="grid gap-4 lg:grid-cols-[1fr_520px]">
                <section className="card min-w-0 p-4 sm:p-5">
                  <div className="flex items-baseline justify-between gap-2"><h2 className="font-bold">Cars by source</h2><span className="text-xs text-slate-500">{total} car{total === 1 ? "" : "s"}</span></div>
                  <Bars groups={groups} total={total} />
                  {notRecorded > 0 && <p className="mt-3 text-xs text-slate-500">&ldquo;{NOT_RECORDED}&rdquo; is cars from before the booking question was added, or added by staff without it.</p>}
                </section>
                <section className="card min-w-0 p-4 sm:p-5">
                  <div className="flex items-baseline justify-between gap-2"><h2 className="font-bold">Week by week</h2><span className="text-xs text-slate-500">Top sources · last 8 weeks</span></div>
                  <Weeks rows={weekRows ?? []} now={now} />
                </section>
              </div>

              <section className="card overflow-hidden">
                <div className="px-5 pb-2 pt-4"><h2 className="font-bold">All sources</h2></div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-sm">
                    <thead>
                      <tr className="border-b border-slate-100 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="py-2.5 pl-5 text-left">Source</th>
                        <th className="text-right">Cars</th>
                        <th className="w-[170px] pl-6 text-left">Share</th>
                        <th className="text-right">Avg stay</th>
                        {prevTotal != null && <th className="text-right" title={range.vs}>Change</th>}
                        <th className="pr-5 text-right">Last booking</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groups.map((g) => (
                        <tr key={g.name} className="border-b border-slate-50 last:border-0">
                          <td className={`py-3 pl-5 font-semibold ${g.name === NOT_RECORDED ? "text-slate-400" : ""}`}>{g.name}</td>
                          <td className="text-right font-bold">{g.cars}</td>
                          <td className="pl-6">
                            <div className="flex items-center gap-2">
                              <div className="h-1.5 w-24 rounded-full bg-slate-100">
                                <div className="h-1.5 rounded-full" style={{ width: `${pct(g.cars, total)}%`, background: g.name === NOT_RECORDED ? "#94a3b8" : BAR }} />
                              </div>
                              <span className="text-slate-600">{pct(g.cars, total)}%</span>
                            </div>
                          </td>
                          <td className="text-right text-slate-600">{(g.days / g.cars).toFixed(1)} days</td>
                          {prevTotal != null && <td className="text-right"><Delta d={g.cars - g.prev} /></td>}
                          <td className="pr-5 text-right text-slate-500">{lastBooking(g.last)}</td>
                        </tr>
                      ))}
                      <tr className="bg-slate-50/70">
                        <td className="py-3 pl-5 font-bold">Total</td>
                        <td className="text-right font-extrabold">{total}</td>
                        <td className="pl-6 text-slate-500">100%</td>
                        <td className="text-right text-slate-600">{(rows.reduce((a, r) => a + r.days, 0) / total).toFixed(1)} days</td>
                        {prevTotal != null && <td className="text-right"><Delta d={total - prevTotal} /></td>}
                        <td className="pr-5" />
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {review.length > 0 && (
            <section className="card border-amber-200 bg-amber-50/60 p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700"><GitMerge className="h-4 w-4" /></span>
                <div className="text-sm">
                  <b>New names typed by guests</b>
                  <div className="text-slate-600">Move each one to the right site so the counts stay right. If you can&rsquo;t tell, move it to Unknown. &ldquo;Add to list&rdquo; makes it a real site guests can search for.</div>
                </div>
              </div>
              <ul className="mt-3 space-y-2">
                {review.map((s) => (
                  <li key={s.name} className="flex flex-wrap items-center gap-2 rounded-xl bg-white px-3 py-2.5 text-sm ring-1 ring-amber-100">
                    <span className="min-w-0 flex-1">
                      <b>&ldquo;{s.name}&rdquo;</b> <span className="text-slate-500">· {s.uses} car{s.uses === 1 ? "" : "s"}</span>
                      {s.like && <span className="text-slate-600"> · looks like <b>{s.like}</b></span>}
                    </span>
                    {s.like && <button disabled={busy === s.name} className="btn-primary h-8 px-3 text-xs" onClick={() => manage("merge", s.name, s.like!)}>Move to {s.like}</button>}
                    <span className="flex items-center gap-1.5">
                      <select aria-label={`Move cars from ${s.name} to`} value={moveTo[s.name] ?? ""} onChange={(e) => setMoveTo((m) => ({ ...m, [s.name]: e.target.value }))}
                        className="input h-8 w-auto py-0 pl-2.5 pr-8 text-xs">
                        <option value="">Move cars to&hellip;</option>
                        {targets.filter((n) => siteKey(n) !== "unknown").map((n) => <option key={n} value={n}>{n}</option>)}
                        <option value={UNKNOWN}>Unknown (can&rsquo;t tell)</option>
                      </select>
                      {moveTo[s.name] && <button disabled={busy === s.name} className="btn-primary h-8 px-3 text-xs" onClick={() => manage("merge", s.name, moveTo[s.name])}>Move</button>}
                    </span>
                    <button disabled={busy === s.name} className="btn-secondary h-8 px-3 text-xs" onClick={() => manage("keep", s.name)}>Add to list</button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {hasMain && buttonRows.length > 0 && (
            <section className="card p-4">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><LayoutGrid className="h-4 w-4" /></span>
                <div className="text-sm">
                  <b>Guest form buttons</b>
                  <div className="text-slate-500">Sites switched on show as a button on the guest form, in this order. The rest are under &ldquo;Somewhere else&rdquo;.</div>
                </div>
              </div>
              <ul className="mt-3 grid gap-x-6 sm:grid-cols-2">
                {buttonRows.map((o) => (
                  <li key={o.name} className="flex items-center justify-between gap-3 border-b border-slate-100 py-2 text-sm">
                    <span className="min-w-0">
                      <span className={o.main ? "font-semibold" : "text-slate-600"}>{o.name}</span>
                      <span className="text-slate-400"> · {o.uses} car{o.uses === 1 ? "" : "s"}</span>
                    </span>
                    <button type="button" role="switch" aria-checked={!!o.main} aria-label={`Show ${o.name} as a main button`} disabled={busy === o.name}
                      onClick={() => manage(o.main ? "main_off" : "main_on", o.name)}
                      className={`relative h-6 w-10 shrink-0 rounded-full transition ${o.main ? "bg-brand-600" : "bg-slate-300"}`}>
                      <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${o.main ? "left-[18px]" : "left-0.5"}`} />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-500">{buttonRows.filter((o) => o.main).length} buttons now. Six fit nicely on a phone; a new button goes to the end.</p>
            </section>
          )}
        </>
      )}
      </>}
    </div>
  );
}

const pct = (n: number, of: number) => (of ? Math.round((n * 100) / of) : 0);

function Tile({ label, value, sub }: { label: string; value: React.ReactNode; sub: React.ReactNode }) {
  return (
    <div className="card p-4">
      <div className="text-xs font-semibold text-slate-500">{label}</div>
      <div className="mt-1 break-words text-[26px] font-extrabold leading-tight tracking-tight sm:text-[28px]">{value}</div>
      <div className="mt-1.5 text-xs text-slate-500">{sub}</div>
    </div>
  );
}

function Delta({ d }: { d: number }) {
  if (d === 0) return <span className="inline-flex items-center gap-0.5 text-xs font-semibold text-slate-400"><Minus className="h-3 w-3" />0</span>;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-semibold ${d > 0 ? "text-emerald-700" : "text-slate-500"}`}>
      {d > 0 ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}{Math.abs(d)}
    </span>
  );
}

/** Horizontal bars, biggest first. Hover (or tap) a bar for its share and average stay. */
function Bars({ groups, total }: { groups: Group[]; total: number }) {
  const [hover, setHover] = useState<string | null>(null);
  // more than 8 sources: the smallest fold into "Other"
  const shown: Group[] = groups.length > 9
    ? [...groups.filter((g) => g.name !== NOT_RECORDED).slice(0, 8),
       groups.filter((g) => g.name !== NOT_RECORDED).slice(8).reduce<Group>((o, g) => ({ ...o, cars: o.cars + g.cars, days: o.days + g.days }), { name: "Other", cars: 0, days: 0, last: null, prev: 0 }),
       ...groups.filter((g) => g.name === NOT_RECORDED)]
    : groups;
  const max = Math.max(...shown.map((g) => g.cars), 1);
  return (
    <div className="mt-3 space-y-1">
      {shown.map((g) => {
        const on = hover === g.name;
        const grey = g.name === NOT_RECORDED || g.name === "Other";
        return (
          <div key={g.name} className="relative grid grid-cols-1 items-center gap-x-3 gap-y-1 py-1 sm:grid-cols-[190px_1fr]"
            onMouseEnter={() => setHover(g.name)} onMouseLeave={() => setHover(null)} onClick={() => setHover(on ? null : g.name)}>
            <div className={`truncate text-sm font-semibold ${grey ? "text-slate-400" : "text-slate-700"}`} title={g.name}>{g.name}</div>
            <div className="flex items-center gap-2.5">
              <div className="h-6 flex-1">
                <div className="h-6 rounded-l-[2px] rounded-r-[4px] transition-colors" style={{ width: `${Math.max((g.cars / max) * 100, 1.5)}%`, background: grey ? "#94a3b8" : on ? BAR_HOVER : BAR }} />
              </div>
              <div className="w-[76px] shrink-0 text-right text-sm"><b>{g.cars}</b> <span className="text-slate-500">· {pct(g.cars, total)}%</span></div>
            </div>
            {on && (
              <div className="fixed-colors pointer-events-none absolute right-24 top-full z-20 -mt-1 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-xl">
                <div className="font-bold">{g.name}</div>
                <div className="mt-1 grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-slate-300">
                  <span>Cars</span><b className="text-right text-white">{g.cars} · {pct(g.cars, total)}%</b>
                  <span>Avg stay</span><b className="text-right text-white">{(g.days / g.cars).toFixed(1)} days</b>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** One line per top source over the last 8 weeks, with a hover crosshair. */
function Weeks({ rows, now }: { rows: Row[]; now: Date }) {
  const [at, setAt] = useState<number | null>(null);
  const W = 480, H = 230, pl = 30, pr = 150, pt = 14, pb = 26;
  const start = now.getTime() - 56 * DAY;
  const week = (iso: string) => Math.min(7, Math.max(0, Math.floor((new Date(iso).getTime() - start) / (7 * DAY))));
  const totals = new Map<string, number>();
  for (const r of rows) if (r.booking_site) totals.set(r.booking_site, (totals.get(r.booking_site) ?? 0) + 1);
  const topNames = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4).map(([n]) => n);
  if (topNames.length === 0) {
    return <div className="flex h-[230px] items-center justify-center text-center text-sm text-slate-500">No booking sites recorded in the last 8 weeks yet.</div>;
  }
  const colors = siteColors(topNames); // same colour per site as on Trends
  const series = topNames.map((n) => {
    const v = Array(8).fill(0) as number[];
    for (const r of rows) if (r.booking_site === n) v[week(r.arrival_at)]++;
    return { n, c: colors.get(n)!, v };
  });
  const mx = Math.max(4, ...series.flatMap((s) => s.v));
  const step = Math.ceil(mx / 4);
  const top = step * 4;
  const x = (i: number) => pl + (i * (W - pl - pr)) / 7;
  const y = (v: number) => pt + (H - pt - pb) * (1 - v / top);
  const label = (i: number) => fmtDate(new Date(start + i * 7 * DAY));
  const ends = series.map((s) => ({ s, yy: y(s.v[7]) })).sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 16) ends[i].yy = ends[i - 1].yy + 16;
  const short = (n: string) => (n.length > 18 ? n.slice(0, 17) + "…" : n);

  return (
    <div className="relative mt-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full text-slate-400" role="img" aria-label="Cars per week by booking source"
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - box.left) / box.width) * W;
          setAt(Math.max(0, Math.min(7, Math.round(((px - pl) / (W - pl - pr)) * 7))));
        }}
        onMouseLeave={() => setAt(null)}>
        {[0, 1, 2, 3, 4].map((t) => (
          <g key={t}>
            <line x1={pl} x2={W - pr} y1={y(t * step)} y2={y(t * step)} stroke="currentColor" strokeOpacity={0.18} />
            <text x={pl - 8} y={y(t * step) + 4} fontSize={11} fill="currentColor" textAnchor="end">{t * step}</text>
          </g>
        ))}
        {[0, 2, 4, 6].map((i) => <text key={i} x={x(i)} y={H - 6} fontSize={11} fill="currentColor" textAnchor="middle">{label(i)}</text>)}
        {at != null && <line x1={x(at)} x2={x(at)} y1={pt} y2={H - pb} stroke="currentColor" strokeDasharray="3 3" />}
        {series.map((s) => (
          <g key={s.n}>
            <polyline fill="none" style={{ stroke: s.c }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" points={s.v.map((v, i) => `${x(i)},${y(v)}`).join(" ")} />
            <circle cx={x(7)} cy={y(s.v[7])} r={3} style={{ fill: s.c }} />
            {at != null && <circle cx={x(at)} cy={y(s.v[at])} r={4.5} style={{ fill: s.c }} stroke="white" strokeWidth={2} />}
          </g>
        ))}
        {ends.map((e) => (
          <text key={e.s.n} x={x(7) + 10} y={e.yy + 4} fontSize={12} fontWeight={600} className="fill-slate-700">
            {short(e.s.n)} <tspan className="fill-slate-500" fontWeight={500}>{e.s.v[7]}</tspan>
          </text>
        ))}
        <rect x={pl} y={pt} width={W - pl - pr} height={H - pt - pb} fill="transparent" />
      </svg>
      {at != null && (
        <div className="fixed-colors pointer-events-none absolute top-1 z-10 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-xl"
          style={at > 3 ? { right: `${100 - (x(at) / W) * 100}%`, marginRight: 14 } : { left: `${(x(at) / W) * 100}%`, marginLeft: 14 }}>
          <div className="font-bold">Week of {label(at)}</div>
          {series.map((s) => (
            <div key={s.n} className="mt-1 flex items-center gap-2 text-slate-300">
              <span className="h-2 w-2 rounded-full" style={{ background: s.c }} />
              <span className="flex-1">{short(s.n)}</span><b className="pl-3 text-white">{s.v[at]}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
