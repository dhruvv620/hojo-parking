"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowRightLeft, ArrowUpDown, Building2, CalendarClock, CalendarRange, CalendarDays, CarFront, ChevronRight, CircleHelp, Clock, Ellipsis, Flag as FlagIcon, FlagOff, LogIn, LogOut,
  Pencil, Plus, Printer, Search, SquareParking, TriangleAlert, Undo2, X,
} from "lucide-react";
import { useParking } from "@/lib/useParking";
import { LOT_CAPACITY } from "@/lib/config";
import { supabaseBrowser } from "@/lib/supabase/client";
import { activeFlag, carLabel, liveStatus, originLabel, overBy, UNREGISTERED_NAME, type Flag, type ParkingRecord } from "@/lib/types";
import { lotFits, vehicleLabel } from "@/lib/lots";
import { DAY, fmtDateTime, fmtDay, fmtDuration, fmtTime, sameDay, startOfDay } from "@/lib/time";
import { checkOutNow, daysToCatchUp, flagOverstayed, markArrived, moveToLot, removeFlag, undoTo } from "@/lib/actions";
import { LOTS, fullLots, lotById, lotName, lotOrderFor, recordLot, type LotId } from "@/lib/lots";
import { UpdateStayDialog } from "@/components/UpdateStayDialog";
import { NewDeviceNotice } from "@/components/NewDeviceNotice";
import { useRun, useToast } from "@/components/Toast";
import { LotFilter, lotsLabel } from "@/components/LotFilter";
import { usePrintList } from "@/components/PrintList";
import { useLotsFull } from "@/lib/useLotsFull";
import { useConfirm } from "@/components/ui/Confirm";
import { Menu, Portal, Select } from "@/components/ui/Dropdown";
import { SortHeader } from "@/components/ui/SortHeader";
import { SORT_LABELS, loadSort, saveSort, sortRecords, type SortKey } from "@/lib/sort";

const DASH_SORTS: SortKey[] = ["checkin_desc", "checkin_asc", "leaves_asc", "leaves_desc", "name_asc", "name_desc", "lot"];
import { Avatar, EmptyState, FlagChip, LotChip, Plate, SectionTitle, VehicleIcon } from "@/components/ui/bits";

/** Filters of the "Cars here now" list. No lots = every lot; no flag = every car. */
type ListView = { lots: LotId[]; flag: Flag | null; q: string };
const ALL_CARS: ListView = { lots: [], flag: null, q: "" };

/** Where cars and SUVs go when Lot 1 is full. */
function nextForCars(full: LotId[]) {
  const next = lotOrderFor("car").find((l) => l !== "lot1" && !full.includes(l));
  if (!next) return "Lot 3 and the spots outside the fence are full too.";
  return next === "lot3" ? "Cars and SUVs go to Lot 3." : `Lot 3 is full too. Cars and SUVs park outside the ${lotName(lotById(next)!.parent)} fence.`;
}

export default function Dashboard() {
  const p = useParking();
  const runAction = useRun();
  const confirm = useConfirm();
  const [stay, setStay] = useState<{ r: ParkingRecord; add: number } | null>(null);
  const toast = useToast();

  // Pop up a notice when a guest checks themselves in with the QR form.
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (p.loading) return;
    const ids = new Set(p.records.map((r) => r.id));
    if (seen.current) {
      for (const r of p.records) {
        if (!seen.current.has(r.id) && r.source === "guest_form" && !r.flag && liveStatus(r, Date.now()) !== "auto_out") {
          const lot = recordLot(r);
          toast(lot
            ? `New self check-in: ${r.guest_name} (${r.license_plate}) → ${lotName(lot)}`
            : `New self check-in: ${r.guest_name} (${r.license_plate}) needs a lot. They were told to ask the front desk.`, lot ? "ok" : "warn");
        }
      }
    }
    seen.current = ids;
  }, [p.records, p.loading, toast]);
  // refresh right away after any button, without waiting for the live update
  const run: typeof runAction = async (action, msg, opts) => {
    const ok = await runAction(action, msg, opts && { ...opts, after: () => { opts.after?.(); p.reload(); } });
    p.reload();
    return ok;
  };

  async function checkOut(r: ParkingRecord) {
    const who = activeFlag(r) === "unregistered" ? r.license_plate : r.guest_name;
    const ok = await confirm({
      title: `Check out ${who}?`,
      message: <>The car <b className="font-mono">{r.license_plate}</b> leaves now and its spot frees up right away.</>,
      confirmText: "Check out",
      icon: "checkout",
    });
    if (ok) run(checkOutNow(r), `${who} checked out. Spot is free.`, { undo: () => undoTo(r) });
  }

  const flagIt = (r: ParkingRecord) =>
    run(flagOverstayed(r), `${r.guest_name} flagged as overstayed. ${r.license_plate} counts in ${lotName(recordLot(r))} again.`, { undo: () => undoTo(r) });

  // what the "Cars here now" list shows; the cards on top and on the right set it
  const [view, setView] = useState<ListView>(ALL_CARS);
  const showCars = (v: Partial<ListView>) => {
    setView({ ...ALL_CARS, ...v });
    document.getElementById("cars-here")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const full = fullLots(p.lotCounts);

  if (p.loading) return <DashboardSkeleton />;

  const arrivingToday = p.upcoming.filter((r) => new Date(r.arrival_at).getTime() < startOfDay(p.now).getTime() + DAY).length;

  return (
    <div className="space-y-6">
      <PageHeader now={p.now} />
      <NewDeviceNotice />

      {p.error && (
        <div className="flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <TriangleAlert className="h-4 w-4 shrink-0" /> Could not load data: {p.error}
        </div>
      )}

      {p.isFull && (
        <div className="flex animate-rise flex-wrap items-center gap-4 rounded-2xl bg-gradient-to-r from-red-600 to-rose-600 px-5 py-4 text-white shadow-lg shadow-red-600/20">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/15">
            <TriangleAlert className="h-5 w-5" />
          </span>
          <div>
            <div className="text-xl font-extrabold tracking-wide">LOT 1 FULL</div>
            <div className="text-sm text-white/90">
              All {LOT_CAPACITY} spots in Lot 1 are taken. {nextForCars(full)}
            </div>
          </div>
        </div>
      )}

      <Overview byLot={p.byLot} total={p.parked.length} arrivingToday={arrivingToday} view={view} onShow={showCars} />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          <LotGrid inside={p.inside} outside={p.byLot.lot1_out} now={p.now} />
          <ParkedTable parked={p.parked} now={p.now} lotFull={p.isFull} view={view} onView={setView}
            onCheckOut={checkOut}
            onUpdateStay={(r) => setStay({ r, add: activeFlag(r) ? daysToCatchUp(r) : 0 })}
            onRemoveFlag={(r) => run(removeFlag(r), "Flag removed. The car no longer counts.", { undo: () => undoTo(r) })}
            lotCounts={p.lotCounts}
            onMove={(r, lot) => run(moveToLot(r, lot), `Moved to ${lotName(lot)}.`)}
          />
        </div>

        <aside className="space-y-6">
          <OverstayedPanel cars={p.overstayed} now={p.now} onCheckOut={checkOut} onShow={() => showCars({ flag: "overstayed" })} />
          <UnregisteredPanel cars={p.unregistered} onCheckOut={checkOut} onShow={() => showCars({ flag: "unregistered" })} />
          <UpcomingPanel upcoming={p.upcoming} parked={p.parked} now={p.now}
            onArrived={(r) => run(markArrived(r, full), `${r.guest_name} checked in.`, { undo: () => undoTo(r) })} />
          <LeavingToday cars={p.leavingToday} now={p.now} />
          <RecentlyLeft cars={p.recentlyLeft} now={p.now} onExtend={(r) => setStay({ r, add: daysToCatchUp(r) })} onFlag={flagIt} />
          <LotSwitches />
        </aside>
      </div>

      <UpdateStayDialog record={stay?.r ?? null} presetAdd={stay?.add ?? 0} onClose={() => setStay(null)} onSaved={p.reload} />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function PageHeader({ now }: { now: number }) {
  const h = new Date(now).getHours();
  const greeting = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{greeting}</h1>
        <p className="mt-1 text-sm text-slate-500">
          {new Date(now).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
        </p>
      </div>
      <span className="flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
        <span className="relative flex h-2 w-2">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
        </span>
        Live
      </span>
    </div>
  );
}

type Show = (v: Partial<ListView>) => void;

function Overview({ byLot, total, arrivingToday, view, onShow }: {
  byLot: Record<LotId | "none", ParkingRecord[]>; total: number; arrivingToday: number; view: ListView; onShow: Show;
}) {
  return (
    <section className="space-y-3 sm:space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-3">
        {LOTS.filter((l) => l.capacity !== null && !l.parent).map((l) => <LotCard key={l.id} lot={l} byLot={byLot} view={view} onShow={onShow} />)}
      </div>
      <div className="card grid grid-cols-3 divide-x divide-slate-100 py-3">
        <MiniStat icon={<CarFront />} label="Total parked" value={total} onClick={() => onShow({})} note={byLot.none.length ? `${byLot.none.length} need${byLot.none.length === 1 ? "s" : ""} a lot` : "All lots"} warn={byLot.none.length > 0} />
        <MiniStat icon={<Building2 />} label="Hotel Lot" value={byLot.hotel.length} onClick={() => onShow({ lots: ["hotel"] })} note="No limit" />
        <MiniStat icon={<CalendarClock />} label="Arriving today" value={arrivingToday} note="Reservations" />
      </div>
    </section>
  );
}

/** One lot: cars, free spots, flagged cars, and the spots outside its fence. Every number opens those cars in the list. */
function LotCard({ lot, byLot, view, onShow }: { lot: (typeof LOTS)[number]; byLot: Record<LotId | "none", ParkingRecord[]>; view: ListView; onShow: Show }) {
  const cars = byLot[lot.id];
  const out = LOTS.find((l) => l.parent === lot.id);
  const size = lot.capacity!;
  const over = cars.filter((r) => activeFlag(r) === "overstayed").length;
  const unreg = cars.filter((r) => activeFlag(r) === "unregistered").length;
  const free = size - cars.length;
  const base = Math.max(size, cars.length);
  const parts = [
    { n: cars.length - over - unreg, color: lot.dot },
    { n: over, color: "bg-red-600" },
    { n: unreg, color: "bg-violet-600" },
  ].filter((x) => x.n > 0);
  const on = (id: LotId) => view.lots.length === 1 && view.lots[0] === id;
  return (
    <div className={`card flex flex-col overflow-hidden transition ${on(lot.id) || (out && on(out.id)) ? "ring-2 ring-brand-400" : ""}`}>
      <button type="button" onClick={() => onShow({ lots: [lot.id] })} title={`Show the cars in ${lot.name}`}
        className="group block w-full p-4 pb-2 text-left transition hover:bg-slate-50 sm:p-5 sm:pb-2">
        <span className="flex flex-wrap items-center gap-x-2">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${lot.dot}`} />
          <span className="font-bold text-slate-900">{lot.name}</span>
          <span className="text-xs text-slate-500">{lot.rule}</span>
          <ChevronRight className="ml-auto h-4 w-4 text-slate-400 transition group-hover:translate-x-0.5" />
        </span>
        <span className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-4xl font-extrabold tabular-nums tracking-tight">
            {cars.length}<span className="ml-1 text-xl font-bold text-slate-400">/ {size}</span>
          </span>
          <FreePill free={free} size={size} />
        </span>
        <span className="mt-3 flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-slate-100" aria-hidden>
          {parts.map((x) => <span key={x.color} className={`h-full transition-all duration-700 ${x.color}`} style={{ width: `${(x.n / base) * 100}%` }} />)}
        </span>
      </button>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1 px-3 pb-3 text-xs text-slate-600 sm:px-4">
        <span className="px-1 py-1">{cars.length - over - unreg} registered</span>
        <FlagCount n={over} flag="overstayed" where={lot.name} onClick={() => onShow({ lots: [lot.id], flag: "overstayed" })} />
        <FlagCount n={unreg} flag="unregistered" where={lot.name} onClick={() => onShow({ lots: [lot.id], flag: "unregistered" })} />
      </div>
      {out && (
        <button type="button" onClick={() => onShow({ lots: [out.id] })} title={`Show the cars outside the ${lot.name} fence`}
          className="group mt-auto flex w-full items-center gap-2 border-t border-dashed border-slate-200 px-4 py-2.5 text-left text-sm transition hover:bg-slate-50 sm:px-5">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${out.dot}`} />
          <span className="font-semibold text-slate-700">Outside the fence</span>
          <span className="ml-auto whitespace-nowrap font-extrabold tabular-nums text-slate-900">{byLot[out.id].length}<span className="font-semibold text-slate-400"> / {out.capacity}</span></span>
          <FreePill small free={out.capacity! - byLot[out.id].length} size={out.capacity!} />
          <ChevronRight className="h-4 w-4 shrink-0 text-slate-400 transition group-hover:translate-x-0.5" />
        </button>
      )}
    </div>
  );
}

function FreePill({ free, size, small }: { free: number; size: number; small?: boolean }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-semibold ring-1 ring-inset ${small ? "rounded-lg px-2 py-0.5 text-xs" : "rounded-xl px-3 py-1.5 text-sm"} ${
      free <= 0 ? "bg-red-50 text-red-700 ring-red-200" : free <= size * 0.15 ? "bg-amber-50 text-amber-700 ring-amber-200" : "bg-emerald-50 text-emerald-700 ring-emerald-200"}`}>
      {free <= 0 && !small && <TriangleAlert className="h-4 w-4" />}
      {free > 0 ? `${free} free` : free === 0 ? "Full" : `${-free} over`}
    </span>
  );
}

function FlagCount({ n, flag, where, onClick }: { n: number; flag: Flag; where: string; onClick: () => void }) {
  if (n === 0) return null;
  const label = flag === "overstayed" ? "overstayed" : "not registered";
  return (
    <button type="button" onClick={onClick} title={`Show the ${label} cars in ${where}`}
      className={`rounded-md px-1.5 py-1 font-semibold underline decoration-dotted underline-offset-2 transition ${flag === "overstayed" ? "text-red-700 hover:bg-red-50" : "text-violet-700 hover:bg-violet-50"}`}>
      {n} {label}
    </button>
  );
}

function MiniStat({ icon, label, value, note, warn, onClick }: { icon: React.ReactNode; label: string; value: number; note: string; warn?: boolean; onClick?: () => void }) {
  const Box = onClick ? "button" : "div";
  return (
    <Box {...(onClick ? { type: "button" as const, onClick, title: "Show these cars" } : {})}
      className={`flex items-center gap-3 px-3 text-left sm:px-5 ${onClick ? "transition hover:opacity-70" : ""}`}>
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600 sm:flex [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
      <div className="min-w-0">
        <div className="text-xs font-medium text-slate-500">{label}</div>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-2xl font-extrabold tabular-nums tracking-tight">{value}</span>
          <span className={`text-xs ${warn ? "font-semibold text-amber-700" : "text-slate-500"}`}>{note}</span>
        </div>
      </div>
    </Box>
  );
}

/* ------------------------------------------------------------------ */

function LotGrid({ inside, outside, now }: { inside: ParkingRecord[]; outside: ParkingRecord[]; now: number }) {
  const fill = (cars: ParkingRecord[], size: number) => Array.from({ length: Math.max(size, cars.length) }, (_, i) => cars[i] ?? null);
  const outSize = lotById("lot1_out")!.capacity!;
  // hover card, drawn on top of the page so it's never cut off at the edges
  const [hover, setHover] = useState<{ r: ParkingRecord; rect: DOMRect } | null>(null);
  useEffect(() => {
    if (!hover) return;
    const hide = () => setHover(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [hover]);
  const tiles = (list: (ParkingRecord | null)[]) => (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] gap-1.5 sm:grid-cols-[repeat(auto-fill,minmax(72px,1fr))] sm:gap-2">
      {list.map((r, i) =>
        r ? (
          <Link key={r.id} href={`/cars/${r.id}`}
            onMouseEnter={(e) => { if (window.matchMedia("(hover: hover)").matches) setHover({ r, rect: e.currentTarget.getBoundingClientRect() }); }}
            onMouseLeave={() => setHover(null)}
            className={`group relative flex h-16 flex-col items-center justify-center rounded-xl px-1 text-white shadow-sm ring-1 ring-inset ring-white/10 transition duration-200 ease-out hover:-translate-y-0.5 hover:shadow-lg ${
              activeFlag(r) === "overstayed" ? "bg-gradient-to-b from-red-500 to-red-600 hover:shadow-red-600/30"
                : activeFlag(r) ? "bg-gradient-to-b from-violet-500 to-violet-600 hover:shadow-violet-600/30"
                : sameDay(r.checkout_at, new Date(now))
                ? "bg-gradient-to-b from-amber-400 to-amber-500 hover:shadow-amber-500/30"
                : "bg-gradient-to-b from-brand-500 to-brand-600 hover:shadow-brand-600/30"
            }`}>
            <span className="absolute left-1.5 top-1 text-[9px] font-semibold opacity-60">{i + 1}</span>
            <span className="w-full truncate text-center text-[11px] font-bold leading-tight tracking-wide">{r.license_plate}</span>
            <span className="w-full truncate text-center text-[10px] leading-tight opacity-80">{r.guest_name === UNREGISTERED_NAME ? r.make ?? "Unknown" : r.guest_name.split(" ")[0]}</span>
          </Link>
        ) : (
          <div key={`empty-${i}`}
            className="flex h-16 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs font-semibold text-slate-300">
            {i + 1}
          </div>
        ),
      )}
    </div>
  );
  return (
    <section className="card p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <SectionTitle icon={<SquareParking />} title="Lot 1 spots" sub={`${inside.length} parked · ${LOT_CAPACITY - Math.min(inside.length, LOT_CAPACITY)} empty`} />
        <div className="flex flex-wrap gap-3 text-xs font-medium text-slate-600">
          <Legend className="bg-brand-600" text="Parked" />
          <Legend className="bg-amber-500" text="Leaving today" />
          <Legend className="bg-red-600" text="Overstayed" />
          <Legend className="bg-violet-600" text="Not registered" />
          <Legend className="border border-dashed border-slate-300 bg-white" text="Empty" />
        </div>
      </div>
      {tiles(fill(inside, LOT_CAPACITY))}
      <div className="mb-2 mt-5 flex items-center gap-2 border-t border-dashed border-slate-200 pt-4 text-sm">
        <span className="h-2.5 w-2.5 rounded-full border-2 border-brand-500" />
        <b className="text-slate-800">Outside the fence</b>
        <span className="text-xs text-slate-500">{outside.length} parked · {Math.max(0, outSize - outside.length)} empty</span>
      </div>
      {tiles(fill(outside, outSize))}
      {hover && <SpotCard r={hover.r} rect={hover.rect} />}
    </section>
  );
}

/** Dark info card above (or below) a hovered spot, kept fully inside the window. */
function SpotCard({ r, rect }: { r: ParkingRecord; rect: DOMRect }) {
  const W = 224, GAP = 8, EDGE = 8;
  const left = Math.min(Math.max(rect.left + rect.width / 2 - W / 2, EDGE), window.innerWidth - W - EDGE);
  const above = rect.top > 110;
  return (
    <Portal>
      <div role="tooltip" className="pointer-events-none fixed z-[60] fixed-colors animate-pop rounded-xl bg-slate-900 p-3 text-left text-xs shadow-xl"
        style={{ width: W, left, ...(above ? { bottom: window.innerHeight - rect.top + GAP } : { top: rect.bottom + GAP }) }}>
        <span className="block font-semibold text-white">{r.guest_name}</span>
        <span className="block text-slate-300">{carLabel(r)}</span>
        <span className="mt-1.5 block text-slate-400">{activeFlag(r) === "overstayed" ? `Was due ${fmtDateTime(r.checkout_at)}` : activeFlag(r) ? "No leaving time" : `Leaves ${fmtDateTime(r.checkout_at)}`}</span>
      </div>
    </Portal>
  );
}

function Legend({ className, text }: { className: string; text: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`inline-block h-3 w-3 rounded ${className}`} />
      {text}
    </span>
  );
}

/* ------------------------------------------------------------------ */

function ParkedTable({ parked, now, lotFull, onCheckOut, onUpdateStay, onMove, onRemoveFlag, lotCounts, view, onView }: {
  parked: ParkingRecord[];
  now: number;
  lotFull: boolean;
  onCheckOut: (r: ParkingRecord) => void;
  onUpdateStay: (r: ParkingRecord) => void;
  onMove: (r: ParkingRecord, lot: LotId) => void;
  onRemoveFlag: (r: ParkingRecord) => void;
  lotCounts: Record<LotId, number>;
  view: ListView;
  onView: (v: ListView) => void;
}) {
  const router = useRouter();
  const { q, lots, flag: only } = view;
  const setQ = (q: string) => onView({ ...view, q });
  const setLots = (lots: LotId[]) => onView({ ...view, lots });
  const { print, sheet } = usePrintList();
  const [sort, setSortState] = useState<SortKey>("leaves_asc");
  useEffect(() => { setSortState(loadSort("hojo.dash.sort", "leaves_asc", DASH_SORTS)); }, []);
  const setSort = (k: SortKey) => { setSortState(k); saveSort("hojo.dash.sort", k); };

  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return parked
      .filter((r) => { const l = recordLot(r); return lots.length === 0 || (!!l && lots.includes(l)); })
      .filter((r) => !only || activeFlag(r) === only)
      .filter((r) =>
        !s ||
        [r.guest_name, r.license_plate, r.confirmation_number, r.make, r.model, r.color, r.room_number, r.phone]
          .some((v) => v?.toLowerCase().includes(s)),
      );
  }, [parked, q, lots, only]);
  const sorted = useMemo(() => sortRecords(rows, sort), [rows, sort]);
  // flagged cars in the lots that are ticked
  const flagged = (f: Flag) => parked.filter((r) => { const l = recordLot(r); return activeFlag(r) === f && (lots.length === 0 || (!!l && lots.includes(l))); }).length;
  const filtered = lots.length > 0 || !!only || !!q.trim();

  return (
    <section id="cars-here" className="card scroll-mt-20 overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 p-5">
        <SectionTitle icon={<CarFront />} title="Cars here now" />
        <LotFilter value={lots} onChange={setLots} counts={lotCounts} total={parked.length} />
        <div role="group" aria-label="Show flagged cars" className="flex flex-wrap gap-1.5">
          {([["overstayed", "Overstayed", "border-red-300 bg-red-50 text-red-700"], ["unregistered", "Not registered", "border-violet-300 bg-violet-50 text-violet-700"]] as const).map(([f, label, tone]) => (
            <button key={f} type="button" aria-pressed={only === f} onClick={() => onView({ ...view, flag: only === f ? null : f })}
              className={`flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-sm font-semibold transition active:scale-95 ${only === f ? tone : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
              {f === "overstayed" ? <FlagIcon className="h-3.5 w-3.5" /> : <CircleHelp className="h-3.5 w-3.5" />} {label} <span className="text-xs tabular-nums opacity-70">{flagged(f)}</span>
            </button>
          ))}
          {filtered && <button type="button" className="btn-ghost h-9 px-2.5 text-sm" onClick={() => onView(ALL_CARS)}><X /> Clear</button>}
        </div>
        {sheet}
        <div className="flex w-full flex-col gap-2 sm:ml-auto sm:w-auto sm:flex-row">
        <Select value={sort} onChange={setSort} ariaLabel="Sort cars" icon={<ArrowUpDown className="h-4 w-4" />}
          className="h-10 w-full shrink-0 text-sm sm:w-auto"
          options={DASH_SORTS.map((k) => ({ value: k, ...SORT_LABELS[k] }))} />
        <div className="relative min-w-0 flex-1 sm:w-60">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input className="input h-10 pl-9 pr-9 text-sm" placeholder="Search name, plate, conf #..."
            value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search cars" />
          {q && (
            <button onClick={() => setQ("")} aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-600">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <button className="btn-secondary h-10 shrink-0" disabled={rows.length === 0} title="Print the cars shown, grouped by lot"
          onClick={() => print({ kind: "here", title: "Cars here now", rows: sorted, filters: [lotsLabel(lots), ...(only ? [only === "overstayed" ? "Overstayed only" : "Not registered only"] : []), ...(q.trim() ? [`Search: "${q.trim()}"`] : [])] })}>
          <Printer /> Print ({rows.length})
        </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={parked.length === 0 ? <SquareParking /> : <Search />}
          title={parked.length === 0 ? "The lot is empty" : q.trim() ? "No cars match your search" : "No cars here"}
          text={parked.length === 0 ? "Cars you check in will show up here." : q.trim() ? "Try a different name or plate number." : "No cars match what you picked above."}
          action={parked.length === 0 ? <Link href="/cars/new" className="btn-primary"><Plus /> Add a car</Link> : <button type="button" className="btn-secondary" onClick={() => onView(ALL_CARS)}>Show all cars</button>} />
      ) : (
        <div className="max-h-[640px] overflow-auto border-t border-slate-100">
          <table className="w-full min-w-[740px] text-sm">
            <thead className="sticky top-0 z-10 bg-slate-50/95 text-left text-[11px] font-semibold uppercase tracking-wider text-slate-500 backdrop-blur">
              <tr>
                <SortHeader className="py-3 pl-5 pr-3" label="Guest" sort={sort} onSort={setSort} first="name_asc" second="name_desc" />
                <th className="px-2.5 py-3">Car</th>
                <SortHeader className="px-2.5 py-3" label="Lot" sort={sort} onSort={setSort} first="lot" />
                <SortHeader className="px-2.5 py-3" label="Checked in" sort={sort} onSort={setSort} first="checkin_desc" second="checkin_asc" />
                <SortHeader className="px-2.5 py-3" label="Leaves" sort={sort} onSort={setSort} first="leaves_asc" second="leaves_desc" />
                <th className="py-3 pl-2 pr-4 text-right"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sorted.map((r) => {
                const left = new Date(r.checkout_at).getTime() - now;
                const soon = left < 6 * 3600_000;
                const flag = activeFlag(r);
                return (
                  <tr key={r.id} className={`group transition-colors ${flag === "overstayed" ? "bg-red-50/60 hover:bg-red-50" : flag ? "bg-violet-50/50 hover:bg-violet-50" : "hover:bg-slate-50/80"}`}>
                    <td className="whitespace-nowrap py-3 pl-5 pr-2">
                      <Link href={`/cars/${r.id}`} className="flex items-center gap-3">
                        <Avatar name={r.guest_name} tone={flag === "overstayed" ? "red" : flag ? "violet" : "brand"} />
                        <span>
                          <span className="block font-semibold text-slate-900 group-hover:text-brand-700">{r.guest_name}</span>
                          <span className="block text-xs text-slate-500">
                            {flag === "overstayed" && r.phone ? r.phone : originLabel(r)}
                            {r.room_number && ` · Room ${r.room_number}`}
                          </span>
                          {flag === "overstayed" && <span className="mt-1 block"><FlagChip flag={flag} /></span>}
                        </span>
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <Plate plate={r.license_plate} state={r.plate_state} />
                      <div className="mt-1 flex items-center gap-1 text-xs text-slate-500">
                        {r.vehicle_type && <VehicleIcon type={r.vehicle_type} className="h-3.5 w-3.5 text-slate-400" />}
                        <span className="max-w-[128px] truncate" title={carLabel(r)}>{carLabel(r)}</span>
                      </div>
                    </td>
                    <td className="px-2.5 py-3">
                      <LotChip lot={recordLot(r)} />
                      {!lotFits(recordLot(r), r.vehicle_type) && <div className="mt-1 text-[11px] font-semibold text-amber-600">Wrong lot for {vehicleLabel(r.vehicle_type)}</div>}
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      <div className="font-medium text-slate-800">{fmtDateTime(r.arrival_at)}</div>
                      <span className="mt-1 text-xs text-slate-500">{fmtDuration(now - new Date(r.arrival_at).getTime())} ago</span>
                    </td>
                    <td className="whitespace-nowrap px-2.5 py-3">
                      {flag === "overstayed" ? (
                        <>
                          <div className="font-medium text-slate-800" title="When it was due to leave">{fmtDateTime(r.checkout_at)}</div>
                          <span className="mt-1 block text-xs font-semibold text-red-700">{overBy(r, now)}</span>
                        </>
                      ) : flag ? (
                        <>
                          <div className="font-medium text-slate-800">No leaving time</div>
                          <Link href={`/cars/${r.id}`} className="mt-1 block text-xs font-semibold text-violet-700 hover:underline">Add guest details</Link>
                        </>
                      ) : (
                        <>
                      <div className="font-medium text-slate-800">{fmtDateTime(r.checkout_at)}</div>
                      <span className={`mt-1 inline-flex items-center gap-1 text-xs ${soon ? "font-semibold text-amber-600" : "text-slate-500"}`}>
                        <Clock className="h-3 w-3" /> in {fmtDuration(left)} · {r.days} day{r.days > 1 ? "s" : ""}
                      </span>
                        </>
                      )}
                    </td>
                    <td className="whitespace-nowrap py-3 pl-2 pr-4 text-right">
                      <div className="flex items-center justify-end gap-1">
                        <button className="btn-secondary btn-sm" onClick={() => onCheckOut(r)} title="Check out" aria-label={`Check out ${flag === "unregistered" ? r.license_plate : r.guest_name}`}>
                          <LogOut /> <span className="hidden 2xl:inline">Check out</span>
                        </button>
                        <Menu items={[
                          { label: "Edit details", icon: <Pencil />, onSelect: () => router.push(`/cars/${r.id}`) },
                          { label: "Update stay / extend", icon: <CalendarRange />, hidden: flag === "unregistered", onSelect: () => onUpdateStay(r) },
                          { label: "Remove overstayed flag", icon: <FlagOff />, hidden: flag !== "overstayed", onSelect: () => onRemoveFlag(r) },
                          ...LOTS.map((l) => ({
                            label: `${l.parent ? `Move outside the ${lotName(l.parent)} fence` : `Move to ${l.name}`}${l.capacity && lotCounts[l.id] >= l.capacity ? " (full)" : ""}`, icon: <ArrowRightLeft />, onSelect: () => onMove(r, l.id),
                            hidden: recordLot(r) === l.id || (l.id === "lot1" && lotFull),
                          })),
                          { label: "Check out now", icon: <LogOut />, onSelect: () => onCheckOut(r), danger: true, divider: true },
                        ]}>
                          <Ellipsis className="h-4 w-4" />
                        </Menu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */

/** Small row of toggles: mark a lot Full so the guest form sends guests to the front desk instead. */
function LotSwitches() {
  const { full, ready, available, setLotFull } = useLotsFull();
  const toast = useToast();
  if (ready && !available) return null; // update 10 not installed yet
  return (
    <section className="card px-4 py-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-500">Guest form: mark a lot full</span>
        {full.length > 0 && <span className="text-[11px] font-semibold text-red-600">{full.length} full</span>}
      </div>
      <div className="grid grid-cols-3 gap-1.5">
        {LOTS.map((l) => {
          const isFull = full.includes(l.id);
          return (
            <button key={l.id} type="button" role="switch" aria-checked={isFull} disabled={!ready}
              title={isFull ? `${l.name} is marked full: guests are told to ask the front desk. Click to open.` : `Click to mark ${l.name} full for guests.`}
              onClick={async () => {
                const err = await setLotFull(l.id, !isFull);
                if (err) return toast(err, "error");
                toast(!isFull ? `${l.name} marked full for guests.` : `${l.name} is open again.`, !isFull ? "warn" : "ok", {
                  label: "Undo",
                  run: async () => {
                    const e = await setLotFull(l.id, isFull);
                    toast(e ?? "Undone.", e ? "error" : "ok");
                  },
                });
              }}
              className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border text-xs font-semibold transition active:scale-95 disabled:opacity-50 ${
                isFull ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isFull ? "bg-red-500" : "bg-emerald-500"}`} />
              <span className="truncate">{l.id === "hotel" ? "Hotel" : l.parent ? `${lotName(l.parent)} outside` : l.name}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function UpcomingPanel({ upcoming, parked, now, onArrived }: {
  upcoming: ParkingRecord[];
  parked: ParkingRecord[];
  now: number;
  onArrived: (r: ParkingRecord) => void;
}) {
  const today = startOfDay(now).getTime();

  const groups = useMemo(() => {
    const map = new Map<number, ParkingRecord[]>();
    for (const r of upcoming) {
      // late reservations (date already passed) are shown under today
      const key = Math.max(today, startOfDay(new Date(r.arrival_at)).getTime());
      map.set(key, [...(map.get(key) ?? []), r]);
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0]);
  }, [upcoming, today]);

  /** Rough guess of how many inside spots will be free when that day starts. */
  function forecast(day: number, arriving: number) {
    const dayStart = day === today ? now : day;
    const stillParked = parked.filter((r) => recordLot(r) === "lot1" && (activeFlag(r) || new Date(r.checkout_at).getTime() > dayStart)).length;
    const earlierRes = upcoming.filter((r) => {
      const a = Math.max(now, new Date(r.arrival_at).getTime());
      return startOfDay(a).getTime() < day && a + r.days * DAY > dayStart;
    }).length;
    const free = Math.max(0, LOT_CAPACITY - Math.min(LOT_CAPACITY, stillParked + earlierRes));
    return { free, overflow: Math.max(0, arriving - free) };
  }

  return (
    <section className="card p-5">
      <SectionTitle icon={<CalendarDays />} title="Upcoming reservations" sub="They take a spot only after you press Arrived." />
      {groups.length === 0 ? (
        <EmptyState compact icon={<CalendarDays />} title="No future reservations" />
      ) : (
        <div className="mt-4 space-y-5">
          {groups.map(([day, list]) => {
            const f = forecast(day, list.length);
            return (
              <div key={day}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-800">
                    {day === today ? "Today" : day === today + DAY ? "Tomorrow" : fmtDay(new Date(day))}
                    <span className="ml-1.5 font-medium text-slate-400">{list.length}</span>
                  </h3>
                  <span className={`chip ${f.overflow > 0 ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`}>
                    {f.overflow > 0 ? `~${f.overflow} may go to Lot 3` : `~${f.free} spot${f.free === 1 ? "" : "s"} free`}
                  </span>
                </div>
                <ul className="space-y-2">
                  {list.map((r) => {
                    const late = new Date(r.arrival_at).getTime() < now;
                    return (
                      <li key={r.id} className="group flex items-center gap-3 rounded-xl border border-slate-200/80 p-2.5 transition hover:border-slate-300 hover:shadow-sm">
                        <Avatar name={r.guest_name} tone="violet" />
                        <Link href={`/cars/${r.id}`} className="min-w-0 flex-1">
                          <div className="truncate text-sm font-semibold group-hover:text-brand-700">{r.guest_name}</div>
                          <div className="truncate text-xs text-slate-500">
                            {r.confirmation_number && `#${r.confirmation_number} · `}{r.license_plate} · {r.days}d ·{" "}
                            {late ? <span className="font-medium text-amber-600">expected {fmtTime(r.arrival_at)}</span> : fmtTime(r.arrival_at)}
                          </div>
                        </Link>
                        {day === today && (
                          <button className="btn-primary btn-sm" onClick={() => onArrived(r)}>
                            <LogIn /> Arrived
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

function LeavingToday({ cars, now }: { cars: ParkingRecord[]; now: number }) {
  return (
    <section className="card p-5">
      <SectionTitle icon={<Clock />} title="Leaving today" sub={cars.length ? `${cars.length} car${cars.length > 1 ? "s" : ""} due out` : undefined} />
      {cars.length === 0 ? (
        <EmptyState compact icon={<Clock />} title="Nobody is due out today" />
      ) : (
        <ul className="mt-3 space-y-1">
          {cars.map((r) => (
            <li key={r.id}>
              <Link href={`/cars/${r.id}`} className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-slate-50">
                <Avatar name={r.guest_name} tone="amber" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{r.guest_name}</span>
                  <span className="block truncate text-xs text-slate-500">{r.license_plate} · {lotName(recordLot(r))}</span>
                </span>
                <span className="text-right text-xs">
                  <span className="block font-semibold text-slate-800">{fmtTime(r.checkout_at)}</span>
                  <span className="block text-slate-500">in {fmtDuration(new Date(r.checkout_at).getTime() - now)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Cars past their check-out that staff flagged as still in the lot. */
function OverstayedPanel({ cars, now, onCheckOut, onShow }: { cars: ParkingRecord[]; now: number; onCheckOut: (r: ParkingRecord) => void; onShow: () => void }) {
  if (cars.length === 0) return null;
  return (
    <section className="card p-5" aria-label="Overstayed cars">
      <div className="flex items-start justify-between gap-2">
        <SectionTitle icon={<FlagIcon />} title="Overstayed" sub="Past check-out, still in the lot. They count." />
        <button type="button" onClick={onShow} title="Show all overstayed cars in the list" className="chip shrink-0 bg-red-50 text-red-700 ring-1 ring-inset ring-red-200 transition hover:bg-red-100">See all {cars.length} <ChevronRight className="h-3 w-3" /></button>
      </div>
      <ul className="mt-3 max-h-96 space-y-1 overflow-y-auto">
        {cars.map((r) => (
          <li key={r.id} className="flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-slate-50">
            <Avatar name={r.guest_name} tone="red" />
            <Link href={`/cars/${r.id}`} className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{r.guest_name}</span>
              <span className="block truncate text-xs text-slate-500">{r.license_plate} · {lotName(recordLot(r))}</span>
              <span className="block text-xs font-semibold text-red-700">{overBy(r, now)}</span>
            </Link>
            <button className="btn-secondary btn-sm" onClick={() => onCheckOut(r)} aria-label={`Check out ${r.guest_name}`}>Check out</button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Cars found in the lots that nobody checked in, grouped by lot. */
function UnregisteredPanel({ cars, onCheckOut, onShow }: { cars: ParkingRecord[]; onCheckOut: (r: ParkingRecord) => void; onShow: () => void }) {
  const [all, setAll] = useState(false);
  if (cars.length === 0) return null;
  const sorted = [...cars].sort((a, b) => (recordLot(a) ?? "z").localeCompare(recordLot(b) ?? "z") || a.license_plate.localeCompare(b.license_plate));
  const shown = all ? sorted : sorted.slice(0, 4);
  return (
    <section className="card p-5" aria-label="Cars not registered">
      <div className="flex items-start justify-between gap-2">
        <SectionTitle icon={<CircleHelp />} title="Not registered" sub="In the lot, but nobody checked them in. They count." />
        <button type="button" onClick={onShow} title="Show all not registered cars in the list" className="chip shrink-0 bg-violet-50 text-violet-700 ring-1 ring-inset ring-violet-200 transition hover:bg-violet-100">See all {cars.length} <ChevronRight className="h-3 w-3" /></button>
      </div>
      <ul className="mt-3 max-h-[28rem] overflow-y-auto">
        {shown.map((r, i) => (
          <li key={r.id}>
            {(i === 0 || recordLot(shown[i - 1]) !== recordLot(r)) && (
              <div className="px-2 pb-1 pt-2 text-xs font-bold text-slate-500">{lotName(recordLot(r))} · {cars.filter((x) => recordLot(x) === recordLot(r)).length}</div>
            )}
            <div className="flex items-center gap-3 rounded-xl px-2 py-1.5 transition hover:bg-slate-50">
              <Link href={`/cars/${r.id}`} className="min-w-0 flex-1" title="Open to add the guest's details">
                <Plate plate={r.license_plate} state={r.plate_state} />
                <span className="mt-0.5 block truncate text-xs text-slate-500">{carLabel(r)}</span>
              </Link>
              <button className="btn-secondary btn-sm" onClick={() => onCheckOut(r)} aria-label={`Check out ${r.license_plate}`}>Check out</button>
            </div>
          </li>
        ))}
      </ul>
      {cars.length > 4 && (
        <button className="mt-2 px-2 text-sm font-semibold text-brand-700 hover:underline" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all ${cars.length}`}
        </button>
      )}
    </section>
  );
}

function RecentlyLeft({ cars, now, onExtend, onFlag }: {
  cars: ParkingRecord[]; now: number; onExtend: (r: ParkingRecord) => void; onFlag: (r: ParkingRecord) => Promise<boolean>;
}) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<ParkingRecord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const term = q.trim().replace(/[,()%*\\"]/g, " ").trim();

  // older cars: anyone who left, by plate or name
  useEffect(() => {
    setFound(null);
    setFailed(false);
    if (term.length < 2) return;
    let gone = false;
    const t = setTimeout(async () => {
      const { data, error } = await supabaseBrowser().from("parking_records").select("*")
        .or(`guest_name.ilike."%${term}%",license_plate.ilike."%${term}%"`)
        .in("status", ["parked", "checked_out"]).order("arrival_at", { ascending: false }).limit(40);
      if (gone) return;
      if (error) setFailed(true);
      else setFound((data as ParkingRecord[]).filter((r) => liveStatus(r, Date.now()) !== "parked").slice(0, 8));
    }, 250);
    return () => { gone = true; clearTimeout(t); };
  }, [term]);

  const searching = term.length >= 2;
  const list = searching ? found ?? [] : cars;
  return (
    <section className="card p-5">
      <SectionTitle icon={<LogOut />} title={searching ? "Checked out" : "Checked out (last 24 hrs)"} sub="Car still in the lot? Flag it and it counts again." />
      <div className="relative mt-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input className="input h-10 pl-9 text-sm" placeholder="Find an older car: plate or name" aria-label="Find an older checked-out car"
          value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {failed ? (
        <p className="mt-3 text-sm text-red-700">Could not search. Check the connection and try again.</p>
      ) : searching && !found ? (
        <p className="mt-3 text-sm text-slate-500">Looking...</p>
      ) : list.length === 0 ? (
        <EmptyState compact icon={<LogOut />} title={searching ? "No checked-out car found" : "No recent check-outs"} />
      ) : (
        <ul className="mt-2 divide-y divide-slate-100">
          {list.map((r) => {
            const auto = liveStatus(r, now) === "auto_out";
            return (
              <li key={r.id} className="px-2 py-2.5">
                <Link href={`/cars/${r.id}`} className="flex items-center gap-3">
                  <Avatar name={r.guest_name} tone="slate" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{r.guest_name}</span>
                    <span className="block truncate text-xs text-slate-500">
                      {r.license_plate} · {auto ? "auto" : "manual"} · {fmtDateTime(auto ? r.checkout_at : r.checked_out_at)}
                    </span>
                    <span className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">Left from <LotChip lot={recordLot(r)} /></span>
                  </span>
                </Link>
                <div className="mt-2 flex gap-2 pl-12">
                  <button className="btn-secondary btn-sm !text-red-700" onClick={async () => { if (await onFlag(r)) setQ(""); }} aria-label={`Flag ${r.guest_name} as overstayed`}>
                    <FlagIcon /> Overstayed
                  </button>
                  <button className="btn-secondary btn-sm" onClick={() => onExtend(r)}><Undo2 /> Extend</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <div className="skeleton h-9 w-56" />
      <div className="grid gap-4 md:grid-cols-[320px_1fr]">
        <div className="skeleton h-36 rounded-2xl" />
        <div className="grid grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton h-36 rounded-2xl" />)}
        </div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="skeleton h-96 rounded-2xl" />
        <div className="skeleton h-96 rounded-2xl" />
      </div>
    </div>
  );
}
