"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Hourglass } from "lucide-react";
import { type Analysis, NOT_RECORDED, OTHER, dayLabel, monthLabel, monthYear, siteColors } from "@/lib/forecast";

const cars = (n: number) => `${n} car${n === 1 ? "" : "s"}`;
const change = (n: number, was: number) => (was ? Math.round(((n - was) / was) * 100) : null);
const NOT_YET = "Not enough history yet";

/** The 6 busiest sites, then "Other websites" and "Not recorded". Colours stay with the site. */
function useSites(a: Analysis) {
  const sum = new Map<string, number>();
  for (const x of a.months) for (const [n, c] of x.sites) sum.set(n, (sum.get(n) ?? 0) + c);
  const named = [...sum].filter(([n]) => n !== NOT_RECORDED).sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0])).map(([n]) => n);
  const top = named.slice(0, 6), rest = new Set(named.slice(6));
  const colors = siteColors(top);
  top.sort((p, q) => colors.get(p)!.localeCompare(colors.get(q)!));
  const list = [...top.map((name) => ({ name, color: colors.get(name)! })),
    ...(rest.size ? [{ name: OTHER, color: "var(--viz-7)" }] : []),
    ...(sum.has(NOT_RECORDED) ? [{ name: NOT_RECORDED, color: "var(--viz-none)" }] : [])];
  const of = (sites: Map<string, number>, name: string) =>
    name === OTHER ? [...sites].reduce((t, [n, c]) => t + (rest.has(n) ? c : 0), 0) : sites.get(name) ?? 0;
  return { list, of, rest };
}

export function Trends({ a }: { a: Analysis }) {
  const { list, of } = useSites(a);
  const m = monthLabel(a.cur, true);
  const real = list.filter((s) => s.name !== NOT_RECORDED && s.name !== OTHER);
  const monthsOnly = a.full.slice(-12);
  const lineMax = Math.max(1, ...real.flatMap((s) => monthsOnly.map((x) => of(x.sites, s.name))));
  const table = a.months.slice(-12);
  const wdMax = Math.max(...a.weekdays, 0.1);
  if (!a.months.some((x) => x.total)) return <Empty text="No cars have been checked in yet. The trends appear here once they are." />;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Stat label={`${m} so far`} value={cars(a.soFar)} sub={a.thisMonth ? `On pace for about ${a.thisMonth.value}` : "Needs 2 weeks of cars to show the pace"} />
        <Stat label="Growth" value={a.growth == null ? "–" : <Pct n={a.growth} />}
          sub={a.growth == null ? "Needs 2 full months" : `${monthLabel(a.last!.m)} vs ${monthLabel(a.before!.m)}: ${a.before!.total} to ${cars(a.last!.total)}`} />
        <Stat label="Average growth" value={a.avgGrowth == null ? "–" : <Pct n={a.avgGrowth} />}
          sub={a.avgGrowth == null ? "Needs 3 full months" : `Per month since ${monthLabel(a.full[0].m, true)}`} />
        <Stat label="Best full month" value={a.best ? monthYear(a.best.m) : "–"} sub={a.best ? cars(a.best.total) : "Needs 1 full month"} />
      </div>

      <Card title="Cars per month, by website" sub="The percent under a month is the change from the month before. The pale part of this month is still expected.">
        <Legend items={list} />
        <Months a={a} list={list} of={of} />
      </Card>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Card title="Each website on its own" sub={a.last ? `Full months, all on the same scale. Big number is ${monthLabel(a.last.m, true)}.` : "Fills in after the first full month."}>
          {a.last && real.length > 0 ? (
            <>
              <div className="mt-4 grid gap-x-6 gap-y-5 grid-cols-2 xl:grid-cols-3">
                {real.map((s) => {
                  const v = monthsOnly.map((x) => of(x.sites, s.name));
                  const c = a.sitesComparable ? change(v.at(-1)!, of(a.before!.sites, s.name)) : null;
                  return (
                    <div key={s.name} className="min-w-0">
                      <div className="truncate text-sm font-semibold text-slate-700">{s.name}</div>
                      <div className="flex items-baseline gap-2 text-sm text-slate-500"><b className="text-lg text-slate-900">{v.at(-1)}</b> cars {c != null && <Pct n={c} small />}</div>
                      <Spark v={v} max={lineMax} color={s.color} label={`${s.name}: ${v.map((n, i) => `${monthLabel(monthsOnly[i].m)} ${n}`).join(", ")}`} />
                    </div>
                  );
                })}
              </div>
              {!a.sitesComparable && <p className="mt-4 text-xs text-slate-500">Growth per website shows once the website is recorded for most cars in two full months.</p>}
            </>
          ) : <Wait text={NOT_YET} />}
        </Card>
        <Card title="Busiest arrival days" sub={`Average cars per day, last ${a.rateDays >= 56 ? "8 weeks" : `${a.rateDays} days`}`}>
          {a.enoughDays ? (
            <div className="mt-4 space-y-2.5">
              {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                const v = a.weekdays[d];
                return (
                  <div key={d} className="flex items-center gap-3 text-sm">
                    <span className="w-8 text-slate-600">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d]}</span>
                    <div className="h-4 flex-1"><div className="h-4 rounded-r-[4px]" style={{ width: `${(v / wdMax) * 100}%`, background: v === wdMax ? "var(--viz-1)" : "var(--viz-soft)" }} /></div>
                    <b className="w-9 text-right tabular-nums">{v.toFixed(1)}</b>
                  </div>
                );
              })}
            </div>
          ) : <Wait text="Needs 2 weeks of cars" />}
        </Card>
      </div>

      <section className="card overflow-hidden">
        <div className="px-5 pb-2 pt-4"><h2 className="font-bold">Month by month numbers</h2></div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="border-b border-slate-100 text-xs text-slate-500">
                <th className="py-2.5 pl-5 pr-3 text-left font-semibold">Website</th>
                {table.map((x) => <th key={x.m} className="whitespace-nowrap px-3 text-right font-semibold">{monthLabel(x.m)}{x.m === a.cur ? " so far" : ""}</th>)}
                <th className="whitespace-nowrap pl-3 pr-5 text-right font-semibold">Share</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => {
                const all = table.reduce((t, x) => t + of(x.sites, s.name), 0), sum = table.reduce((t, x) => t + x.total, 0);
                return (
                  <tr key={s.name} className="border-b border-slate-50">
                    <td className="whitespace-nowrap py-2.5 pl-5 pr-3 font-semibold"><Dot c={s.color} />{s.name}</td>
                    {table.map((x) => <td key={x.m} className="px-3 text-right">{of(x.sites, s.name)}</td>)}
                    <td className="pl-3 pr-5 text-right text-slate-600">{sum ? Math.round((all / sum) * 100) : 0}%</td>
                  </tr>
                );
              })}
              <tr className="font-bold"><td className="py-3 pl-5 pr-3">Total</td>{table.map((x) => <td key={x.m} className="px-3 text-right">{x.total}</td>)}<td className="pl-3 pr-5 text-right">100%</td></tr>
            </tbody>
          </table>
        </div>
        {!a.months[0].full && a.months.length > 1 && <p className="px-5 pb-4 pt-1 text-xs text-slate-500">{monthLabel(a.months[0].m, true)} is left out of the growth numbers because the system started partway through it.</p>}
      </section>
    </>
  );
}

export function Forecast({ a }: { a: Analysis }) {
  const { list, rest } = useSites(a);
  const peak = a.fullest.known + a.fullest.extra;
  const nm = monthLabel(a.cur + 1, true);
  const compare = a.lastTracked && a.last;
  const by = list.map((s) => ({ ...s,
    cars: a.nextSites.filter((x) => (s.name === OTHER ? rest.has(x.name) : x.name === s.name)).reduce((t, x) => t + x.cars, 0),
    was: a.last ? [...a.last.sites].filter(([n]) => (s.name === OTHER ? rest.has(n) : n === s.name)).reduce((t, [, c]) => t + c, 0) : 0 }));

  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        <Stat label={`${monthLabel(a.cur, true)} will end near`} value={a.thisMonth ? cars(a.thisMonth.value) : "–"} sub={a.thisMonth ? `Likely ${a.thisMonth.low} to ${a.thisMonth.high}` : "Needs 2 weeks of cars"} />
        <Stat label={`${nm} forecast`} value={a.next ? cars(a.next[0].value) : "–"} sub={a.next ? `Likely ${a.next[0].low} to ${a.next[0].high}` : "Needs 3 full months"} />
        <Stat label="Lot 1 fullest evening" value={dayLabel(a.fullest.day, { weekday: "short", month: "short", day: "numeric" })}
          sub={peak >= a.capacity ? <b className="text-red-700">Could fill up: {peak} cars for {a.capacity} spots</b> : `${peak} of ${a.capacity} spots expected`} />
        <Stat label="Reservations ahead" value={cars(a.reservations)} sub="All lots, next 14 days" />
      </div>

      <Card title="Next 3 months" sub="The solid line is real cars. The dashed line is the forecast, and the shaded area is the likely range.">
        {a.next && a.thisMonth ? <Ahead a={a} /> : (
          <Wait text={NOT_YET} more={`The forecast needs 3 full months of cars. You have ${a.full.length} so far. It turns on by itself.`} />
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.75fr_1fr]">
        <Card title="Lot 1, next 14 days" sub="Cars expected in the lot each evening, so you know when it could fill up. Flagged cars count until you check them out">
          <Legend items={[{ name: "Here now or reserved", color: "var(--viz-1)" }, ...(a.enoughDays ? [{ name: "Expected new cars", color: "var(--viz-soft)" }] : [])]} />
          <LotDays a={a} />
          {!a.enoughDays && <p className="mt-2 text-xs text-slate-500">Expected new cars are added once there are 2 weeks of cars to learn from.</p>}
        </Card>
        <Card title={`${nm} by website`} sub={a.next ? (compare ? `Expected cars, change vs ${monthLabel(a.last!.m, true)}` : "Expected cars") : undefined}>
          {a.next ? (
            <div className="mt-3 text-sm">
              {by.map((s) => (
                <div key={s.name} className="flex items-center gap-2 border-b border-slate-100 py-2.5 last:border-0">
                  <span className="min-w-0 flex-1 truncate font-semibold"><Dot c={s.color} />{s.name}</span>
                  <b className="tabular-nums">{s.cars}</b>
                  {compare && <span className="w-16 text-right">{change(s.cars, s.was) != null ? <Pct n={change(s.cars, s.was)!} small /> : <span className="text-xs text-slate-400">new</span>}</span>}
                </div>
              ))}
            </div>
          ) : <Wait text={NOT_YET} />}
        </Card>
      </div>
      <p className="text-xs text-slate-500">How it works: this month uses your usual cars for each weekday. Later months follow the growth of your last full months. It does not know about holidays or seasons, so treat it as a guide.</p>
    </>
  );
}

// ---------- charts ----------

const H = 270, PL = 34, PB = 40, PT = 26;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const o = new ResizeObserver((e) => setW(Math.floor(e[0].contentRect.width)));
    o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Round axis: 4 steps of a clean whole number. */
function axis(max: number) {
  const raw = Math.max(1, max / 4), p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((s) => s >= raw && Number.isInteger(s)) ?? Math.ceil(raw);
  return { top: step * 4, ticks: [0, 1, 2, 3, 4].map((i) => i * step) };
}

type Tip = { title: string; rows: { name: string; value: React.ReactNode; color?: string }[] };

/** Grid, axis, one hover/tap/keyboard area per column, and the tooltip. */
function Plot({ n, max, label, tip, children }: {
  n: number; max: number; label: string; tip: (i: number) => Tip;
  children: (p: { x: (i: number) => number; y: (v: number) => number; band: number; w: number }) => React.ReactNode;
}) {
  const [ref, w] = useWidth();
  const [at, setAt] = useState<number | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [tipW, setTipW] = useState(0);
  useLayoutEffect(() => { if (tipRef.current) setTipW(tipRef.current.offsetWidth); }, [at, w]);
  const { top, ticks } = axis(max);
  const band = (w - PL) / n;
  const x = (i: number) => PL + band * (i + 0.5);
  const y = (v: number) => PT + (H - PT - PB) * (1 - v / top);
  const t = at != null && at < n ? tip(at) : null;
  // beside the column, on the side with more room, and never outside the card
  const off = Math.min(band / 2, 24) + 6;
  const tipX = at == null ? 0 : Math.max(0, Math.min(w - tipW, x(at) > w / 2 ? x(at) - off - tipW : x(at) + off));
  return (
    <div ref={ref} className="relative mt-3" style={{ height: H }}>
      {w > 0 && (
        <svg width={w} height={H} role="group" aria-label={label} className="block overflow-visible text-slate-500" onMouseLeave={() => setAt(null)}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PL} x2={w} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={0.16} />
              <text x={PL - 8} y={y(v) + 4} fontSize={12} textAnchor="end" fill="currentColor">{v}</text>
            </g>
          ))}
          {at != null && <rect x={PL + band * at} y={PT} width={band} height={H - PT - PB} fill="currentColor" opacity={0.07} rx={4} />}
          {children({ x, y, band, w })}
          {Array.from({ length: n }, (_, i) => {
            const c = tip(i);
            return <rect key={i} x={PL + band * i} y={0} width={band} height={H} fill="transparent" tabIndex={0} role="img" className="outline-none"
              aria-label={`${c.title}: ${c.rows.map((r) => `${r.name} ${r.value}`).join(", ")}`}
              onMouseEnter={() => setAt(i)} onClick={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} />;
          })}
        </svg>
      )}
      {t && (
        <div ref={tipRef} className="fixed-colors pointer-events-none absolute top-0 z-20 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-xl"
          style={{ left: tipX }}>
          <div className="font-bold">{t.title}</div>
          {t.rows.map((r) => (
            <div key={r.name} className="mt-1 flex items-center gap-2 text-slate-300">
              {r.color && <span className="h-2 w-2 rounded-full" style={{ background: r.color }} />}
              <span className="flex-1">{r.name}</span><b className="pl-3 text-white">{r.value}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A bar piece from y1 (top) to y2, with a 2px gap above it; the top piece has round corners. */
function Piece({ cx, w, y1, y2, fill, top }: { cx: number; w: number; y1: number; y2: number; fill: string; top: boolean }) {
  const t = y1 + (top ? 0 : 2), h = y2 - t;
  if (h <= 0) return null;
  const r = top ? Math.min(4, h) : 0, l = cx - w / 2, e = cx + w / 2;
  return <path d={`M${l} ${y2}V${t + r}Q${l} ${t} ${l + r} ${t}H${e - r}Q${e} ${t} ${e} ${t + r}V${y2}Z`} style={{ fill }} />;
}

function Months({ a, list, of }: { a: Analysis; list: { name: string; color: string }[]; of: (s: Map<string, number>, n: string) => number }) {
  const small = useSmall();
  const show = a.months.slice(small ? -6 : -12);
  const end = (x: (typeof show)[number]) => (x.m === a.cur && a.thisMonth ? a.thisMonth.value : x.total);
  const pctOf = (i: number) => {
    const j = a.months.indexOf(show[i]), prev = a.months[j - 1];
    if (!prev?.full || (show[i].m === a.cur && !a.thisMonth)) return null;
    return change(end(show[i]), prev.total);
  };
  return (
    <Plot n={show.length} max={Math.max(...show.map(end))} label="Cars per month by website"
      tip={(i) => {
        const x = show[i], now = x.m === a.cur;
        return { title: `${monthYear(x.m)}${now ? " so far" : ""}`, rows: [
          ...[...list].reverse().map((s) => ({ name: s.name, value: of(x.sites, s.name), color: s.color })).filter((r) => r.value),
          { name: "Total", value: x.total }, ...(now && a.thisMonth ? [{ name: "Expected by month end", value: a.thisMonth.value }] : [])] };
      }}>
      {({ x, y, band }) => show.map((mo, i) => {
        const w = Math.min(24, band * 0.6), p = pctOf(i);
        const parts = [...list.map((s) => ({ c: s.color, v: of(mo.sites, s.name) })), { c: "var(--viz-rest)", v: end(mo) - mo.total }].filter((s) => s.v > 0);
        let sum = 0;
        return (
          <g key={mo.m}>
            {parts.map((s, j) => { const y2 = y(sum); sum += s.v; return <Piece key={j} cx={x(i)} w={w} y1={y(sum)} y2={y2} fill={s.c} top={j === parts.length - 1} />; })}
            <text x={x(i)} y={y(end(mo)) - 8} fontSize={12} fontWeight={700} textAnchor="middle" className="fill-slate-900">{mo.m === a.cur && a.thisMonth ? `~${end(mo)}` : mo.total}</text>
            <text x={x(i)} y={H - PB + 17} fontSize={12} textAnchor="middle" fill="currentColor">{monthLabel(mo.m)}</text>
            {p != null && <text x={x(i)} y={H - PB + 33} fontSize={12} textAnchor="middle" fill="currentColor">{p > 0 ? "+" : ""}{p}%</text>}
          </g>
        );
      })}
    </Plot>
  );
}

function Ahead({ a }: { a: Analysis }) {
  const small = useSmall();
  const past = a.full.slice(small ? -4 : -9);
  const ahead = [{ m: a.cur, ...a.thisMonth! }, ...a.next!];
  const n = past.length + ahead.length, k = past.length - 1, last = past[k];
  return (
    <Plot n={n} max={Math.max(...past.map((p) => p.total), ...ahead.map((p) => p.high))} label="Cars per month and forecast"
      tip={(i) => {
        if (i <= k) return { title: monthYear(past[i].m), rows: [{ name: "Cars", value: past[i].total }] };
        const f = ahead[i - k - 1];
        return { title: monthYear(f.m), rows: [{ name: "Forecast", value: f.value }, { name: "Likely", value: `${f.low} to ${f.high}` }] };
      }}>
      {({ x, y }) => {
        const pts = [{ value: last.total, low: last.total, high: last.total }, ...ahead].map((p, i) => ({ ...p, x: x(k + i) }));
        const blue = "var(--viz-1)";
        return (
          <>
            <polygon style={{ fill: blue }} opacity={0.13} points={[...pts.map((p) => `${p.x},${y(p.high)}`), ...[...pts].reverse().map((p) => `${p.x},${y(p.low)}`)].join(" ")} />
            <polyline fill="none" style={{ stroke: blue }} strokeWidth={2} strokeLinejoin="round" points={past.map((p, i) => `${x(i)},${y(p.total)}`).join(" ")} />
            <polyline fill="none" style={{ stroke: blue }} strokeWidth={2} strokeDasharray="6 5" points={pts.map((p) => `${p.x},${y(p.value)}`).join(" ")} />
            {past.map((p, i) => <circle key={p.m} cx={x(i)} cy={y(p.total)} r={4} style={{ fill: blue }} />)}
            {pts.slice(1).map((p) => <circle key={p.x} cx={p.x} cy={y(p.value)} r={4} strokeWidth={2} style={{ stroke: blue, fill: "var(--viz-surface)" }} />)}
            <text x={x(k)} y={y(last.total) - 13} fontSize={12} fontWeight={700} textAnchor="middle" className="fill-slate-900">{last.total}</text>
            {pts.slice(1).map((p) => <text key={p.x} x={p.x} y={y(p.value) - 13} fontSize={12} fontWeight={700} textAnchor="middle" className="fill-slate-900">{p.value}</text>)}
            {[...past, ...ahead].map((p, i) => <text key={p.m} x={x(i)} y={H - PB + 18} fontSize={12} textAnchor="middle" fill="currentColor">{monthLabel(p.m)}</text>)}
          </>
        );
      }}
    </Plot>
  );
}

function LotDays({ a }: { a: Analysis }) {
  const d = a.lot1;
  return (
    <Plot n={d.length} max={Math.max(a.capacity, ...d.map((p) => p.known + p.extra))} label="Lot 1 cars expected each evening"
      tip={(i) => ({ title: dayLabel(d[i].day, { weekday: "long", month: "short", day: "numeric" }), rows: [
        { name: "Expected new cars", value: d[i].extra, color: "var(--viz-soft)" }, { name: "Here now or reserved", value: d[i].known, color: "var(--viz-1)" },
        { name: "Total", value: `${d[i].known + d[i].extra} of ${a.capacity}` }] })}>
      {({ x, y, band, w }) => (
        <>
          {d.map((p, i) => {
            const bw = Math.min(22, band * 0.7);
            return (
              <g key={p.day}>
                <Piece cx={x(i)} w={bw} y1={y(p.known)} y2={y(0)} fill="var(--viz-1)" top={!p.extra} />
                <Piece cx={x(i)} w={bw} y1={y(p.known + p.extra)} y2={y(p.known)} fill="var(--viz-soft)" top />
                <text x={x(i)} y={H - PB + 17} fontSize={12} textAnchor="middle" fill="currentColor">{dayLabel(p.day, { weekday: "short" }).slice(0, 2)}</text>
                <text x={x(i)} y={H - PB + 33} fontSize={12} textAnchor="middle" fill="currentColor">{dayLabel(p.day, { day: "numeric" })}</text>
              </g>
            );
          })}
          <line x1={PL} x2={w} y1={y(a.capacity)} y2={y(a.capacity)} stroke="currentColor" strokeWidth={1.5} strokeDasharray="6 4" />
          <text x={w} y={y(a.capacity) - 7} fontSize={12} fontWeight={700} textAnchor="end" className="fill-slate-900">Full: {a.capacity}</text>
        </>
      )}
    </Plot>
  );
}

function Spark({ v, max, color, label }: { v: number[]; max: number; color: string; label: string }) {
  const x = (i: number) => (v.length === 1 ? 194 : 4 + (i * 190) / (v.length - 1)), y = (n: number) => 46 - (n / max) * 40;
  return (
    <svg viewBox="0 0 200 50" className="mt-1 block h-auto w-full text-slate-500" role="img" aria-label={label}>
      <title>{label}</title>
      <line x1={0} x2={200} y1={47} y2={47} stroke="currentColor" strokeOpacity={0.25} />
      <polyline fill="none" style={{ stroke: color }} strokeWidth={2} strokeLinejoin="round" points={v.map((n, i) => `${x(i)},${y(n)}`).join(" ")} />
      <circle cx={x(v.length - 1)} cy={y(v.at(-1)!)} r={4} style={{ fill: color }} />
    </svg>
  );
}

function useSmall() {
  const [s, set] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 639px)"), f = () => set(q.matches);
    f(); q.addEventListener("change", f);
    return () => q.removeEventListener("change", f);
  }, []);
  return s;
}

// ---------- small pieces ----------

const Dot = ({ c }: { c: string }) => <i className="mr-2 inline-block h-2.5 w-2.5 rounded-[3px]" style={{ background: c }} />;

function Legend({ items }: { items: { name: string; color: string }[] }) {
  return <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600">{items.map((s) => <span key={s.name}><Dot c={s.color} />{s.name}</span>)}</div>;
}

function Pct({ n, small }: { n: number; small?: boolean }) {
  const Icon = n < 0 ? ChevronDown : ChevronUp;
  return (
    <span className={`inline-flex items-center gap-0.5 font-bold ${small ? "text-xs" : ""} ${n > 0 ? "text-emerald-700" : n < 0 ? "text-red-700" : "text-slate-500"}`}>
      {n !== 0 && <Icon className={small ? "h-3.5 w-3.5" : "h-6 w-6"} aria-label={n < 0 ? "down" : "up"} />}{Math.abs(n)}%
    </span>
  );
}

function Stat({ label, value, sub }: { label: string; value: React.ReactNode; sub: React.ReactNode }) {
  return (
    <div className="card min-w-0 p-4">
      <div className="text-xs font-semibold text-slate-500">{label}</div>
      <div className="mt-1 break-words text-[22px] font-extrabold leading-tight tracking-tight sm:text-[26px]">{value}</div>
      <div className="mt-1.5 text-xs text-slate-500">{sub}</div>
    </div>
  );
}

function Card({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <section className="card min-w-0 p-4 sm:p-5">
      <h2 className="font-bold">{title}</h2>
      {sub && <p className="mt-0.5 text-xs text-slate-500">{sub}</p>}
      {children}
    </section>
  );
}

function Wait({ text, more }: { text: string; more?: string }) {
  return (
    <div className="flex min-h-[160px] flex-col items-center justify-center gap-1 text-center text-sm text-slate-500">
      <Hourglass className="mb-1 h-5 w-5 text-slate-400" /><b className="text-slate-700">{text}</b>{more}
    </div>
  );
}

const Empty = ({ text }: { text: string }) => <div className="card p-10 text-center text-slate-500">{text}</div>;
