"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpDown, CarFront, LayoutGrid, List, Printer, Search, TriangleAlert, X } from "lucide-react";
import { useParking } from "@/lib/useParking";
import { supabaseBrowser } from "@/lib/supabase/client";
import { activeFlag, liveStatus, type ParkingRecord } from "@/lib/types";
import { sameDay } from "@/lib/time";
import { checkOutNow, daysToCatchUp, flagOverstayed, markArrived, moveToLot, removeFlag, undoTo } from "@/lib/actions";
import { fullLots, lotName, recordLot, type LotId } from "@/lib/lots";
import { SORT_LABELS, loadSort, saveSort, sortRecords, type SortKey } from "@/lib/sort";
import { UpdateStayDialog } from "@/components/UpdateStayDialog";
import { NewDeviceNotice } from "@/components/NewDeviceNotice";
import { useRun, useToast } from "@/components/Toast";
import { useCarSearch } from "@/components/CarSearch";
import { LotFilter, lotsLabel } from "@/components/LotFilter";
import { usePrintList } from "@/components/PrintList";
import { LotsPanel } from "@/components/dashboard/LotsPanel";
import { ArrivingList, LeftList, ParkedList, Spots } from "@/components/dashboard/CarLists";
import { CarPanel } from "@/components/dashboard/CarPanel";
import { useConfirm } from "@/components/ui/Confirm";
import { Select } from "@/components/ui/Dropdown";
import { EmptyState } from "@/components/ui/bits";

const DASH_SORTS: SortKey[] = ["leaves_asc", "leaves_desc", "checkin_desc", "checkin_asc", "name_asc", "name_desc", "lot"];

type Tab = "all" | "overstayed" | "unregistered" | "today" | "nolot" | "arriving" | "left";
const TABS: { id: Tab; label: string; tone?: string }[] = [
  { id: "all", label: "In the lots" },
  { id: "overstayed", label: "Overstayed", tone: "bg-red-50 text-red-700" },
  { id: "unregistered", label: "Not registered", tone: "bg-violet-50 text-violet-700" },
  { id: "nolot", label: "Needs a lot", tone: "bg-amber-100 text-amber-800" },
  { id: "today", label: "Leaving today" },
  { id: "arriving", label: "Arriving" },
  { id: "left", label: "Checked out" },
];

export default function Dashboard() {
  const p = useParking();
  const runAction = useRun();
  const confirm = useConfirm();
  const toast = useToast();
  const { q, setQ } = useCarSearch();
  const [stay, setStay] = useState<{ r: ParkingRecord; add: number } | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [lots, setLots] = useState<LotId[]>([]);
  const [spots, setSpots] = useState(false);
  const [open, setOpen] = useState<string | null>(null); // the car shown in the panel
  const { print, sheet } = usePrintList();
  const [sort, setSortState] = useState<SortKey>("leaves_asc");
  useEffect(() => { setSortState(loadSort("hojo.dash.sort", "leaves_asc", DASH_SORTS)); }, []);
  const setSort = (k: SortKey) => { setSortState(k); saveSort("hojo.dash.sort", k); };
  const older = useOlderCars(q);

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

  // what each tab holds, with the picked lots and the search applied
  const lists = useMemo(() => {
    const s = q.trim().toLowerCase();
    const inLot = (r: ParkingRecord) => { const l = recordLot(r); return lots.length === 0 || (!!l && lots.includes(l)); };
    const found = (r: ParkingRecord) => !s || [r.guest_name, r.license_plate, r.confirmation_number, r.make, r.model, r.color, r.room_number, r.phone].some((v) => v?.toLowerCase().includes(s));
    const here = sortRecords(p.parked.filter((r) => inLot(r) && found(r)), sort);
    return {
      all: here,
      overstayed: here.filter((r) => activeFlag(r) === "overstayed"),
      unregistered: here.filter((r) => activeFlag(r) === "unregistered"),
      today: here.filter((r) => !activeFlag(r) && sameDay(r.checkout_at, new Date(p.now))),
      nolot: here.filter((r) => !recordLot(r)),
      arriving: p.upcoming.filter(found),
      left: (older.cars ?? p.recentlyLeft.filter(found)).filter(inLot),
    } satisfies Record<Tab, ParkingRecord[]>;
  }, [p.parked, p.upcoming, p.recentlyLeft, p.now, q, lots, sort, older.cars]);

  if (p.loading) return <DashboardSkeleton />;

  // refresh right away after any button, without waiting for the live update
  const run: typeof runAction = async (action, msg, opts) => {
    const ok = await runAction(action, msg, opts && { ...opts, after: () => { opts.after?.(); p.reload(); older.reload(); } });
    p.reload();
    older.reload();
    return ok;
  };
  async function checkOut(r: ParkingRecord) {
    const who = activeFlag(r) === "unregistered" ? r.license_plate : r.guest_name;
    const ok = await confirm({
      title: `Check out ${who}?`,
      message: <>The car <b>{r.license_plate}</b> leaves now and its spot frees up right away.</>,
      confirmText: "Check out",
      icon: "checkout",
    });
    if (ok) run(checkOutNow(r), `${who} checked out. Spot is free.`, { undo: () => undoTo(r) });
  }
  const flagIt = (r: ParkingRecord) =>
    run(flagOverstayed(r), `${r.guest_name} flagged as overstayed. ${r.license_plate} counts in ${lotName(recordLot(r))} again.`, { undo: () => undoTo(r) });

  const full = fullLots(p.lotCounts);
  const shown: Tab = tab === "nolot" && p.byLot.none.length === 0 ? "all" : tab;
  const rows = lists[shown];
  const inLots = shown !== "arriving" && shown !== "left";
  const car = open && inLots ? p.parked.find((r) => r.id === open) ?? null : null;
  const goTo = (t: Tab) => { setTab(t); setOpen(null); };
  const pickLot = (id: LotId) => {
    setLots(lots.length === 1 && lots[0] === id ? [] : [id]);
    if (!inLots) setTab("all");
    setOpen(null);
    // on a phone the list is below the lots: go there
    if (window.innerWidth < 768) document.getElementById("cars-here")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="space-y-5" data-wide>
      <NewDeviceNotice />

      {p.error && (
        <div role="alert" className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <TriangleAlert className="h-4 w-4 shrink-0" /> Could not load data: {p.error}
        </div>
      )}
      <LotsPanel counts={p.lotCounts} picked={lots} onPick={pickLot} />

      <div className={car ? "grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px] min-[100rem]:grid-cols-[minmax(0,1fr)_400px]" : ""}>
        <section id="cars-here" className="card min-w-0 scroll-mt-4 overflow-hidden" aria-label="Cars">
          <div role="tablist" aria-label="Cars" className="no-scrollbar flex gap-1 overflow-x-auto border-b border-slate-200 px-2 sm:px-3">
            {TABS.filter((t) => t.id !== "nolot" || p.byLot.none.length > 0).map((t) => {
              const on = shown === t.id, n = lists[t.id].length;
              return (
                <button key={t.id} type="button" role="tab" aria-selected={on} onClick={() => goTo(t.id)}
                  className={`-mb-px flex h-[52px] shrink-0 items-center gap-1.5 whitespace-nowrap border-b-[3px] font-semibold ${car ? "px-2.5 xl:px-1.5 xl:text-sm" : "px-2.5"} transition-colors focus-visible:-outline-offset-2 ${on ? "border-brand-600 text-brand-600" : "border-transparent text-slate-600 hover:text-slate-900"}`}>
                  {t.label}
                  <span className={`min-w-6 rounded-md px-1.5 text-center text-[13px] leading-[22px] ${n > 0 && t.tone ? t.tone : "bg-slate-100 text-slate-600"}`}>{n}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3 sm:px-5">
            {shown !== "arriving" && <LotFilter value={lots} onChange={setLots} />}
            <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:min-w-[520px] lg:flex-1 lg:flex-nowrap">
              {/* the same search as the box on top of the other pages */}
              <div className="relative w-full min-w-0 sm:w-auto sm:flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input className="input !h-9 !border-slate-300 !pl-9 !pr-9 sm:text-sm min-[100rem]:!h-10" value={q} onChange={(e) => setQ(e.target.value)}
                  placeholder="Search plate or name" aria-label="Search this list" autoComplete="off" enterKeyHint="search" />
                {q && (
                  <button type="button" onClick={() => setQ("")} aria-label="Clear list search"
                    className="absolute right-0.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              {shown !== "arriving" && <div className="flex w-full items-center gap-2 sm:w-auto">
                {inLots && !spots && (
                  <Select value={sort} onChange={setSort} ariaLabel="Sort cars" icon={<ArrowUpDown className="h-4 w-4" />} className={`btn-sm min-w-0 flex-1 sm:flex-none ${car ? "xl:hidden" : ""}`}
                    options={DASH_SORTS.map((k) => ({ value: k, ...SORT_LABELS[k] }))} />
                )}
                {inLots && <button type="button" className="btn-secondary btn-sm" onClick={() => setSpots(!spots)}>{spots ? <><List /> <span className="max-[379px]:sr-only">List</span></> : <><LayoutGrid /> <span className="max-[379px]:sr-only">Spots</span></>}</button>}
                <button type="button" className="btn-secondary btn-sm btn-icon" disabled={rows.length === 0} title="Print the cars shown, grouped by lot"
                  onClick={() => print({ kind: inLots ? "here" : "history", title: inLots ? "Cars here now" : "Checked out", rows,
                    filters: [lotsLabel(lots), ...(shown === "all" || shown === "left" ? [] : [`${TABS.find((t) => t.id === shown)!.label} only`]), ...(q.trim() ? [`Search: "${q.trim()}"`] : [])] })}>
                  <Printer /> <span className="sr-only">Print</span>
                </button>
              </div>}
            </div>
          </div>
          {shown === "arriving" && <p className="px-4 py-3 text-sm text-slate-600 sm:px-5">A reservation takes a spot only after you press Guest arrived.</p>}
          {shown === "left" && <p className="px-4 pb-3 text-sm text-slate-600 sm:px-5">{older.cars ? "All past cars that match your search." : "The last 24 hours. For an older car, type its plate or name in the search box."} Car still in the lot? Mark it overstayed and it counts again.</p>}
          {sheet}

          {shown === "left" && older.failed ? (
            <p role="alert" className="border-t border-slate-200 px-5 py-6 text-sm text-red-700">Could not search. Check the connection and try again.</p>
          ) : rows.length === 0 && (shown !== "all" || !spots || q.trim()) ? (
            <NoCars tab={shown} searching={!!q.trim()} looking={older.looking} filtered={lots.length > 0} lists={lists} onGo={goTo} onClear={() => { setLots([]); setQ(""); }} />
          ) : shown === "arriving" ? (
            <ArrivingList upcoming={rows} all={p.upcoming} parked={p.parked} now={p.now}
              onArrived={(r) => run(markArrived(r, full), `${r.guest_name} checked in.`, { undo: () => undoTo(r) })} />
          ) : shown === "left" ? (
            <LeftList rows={rows} now={p.now} onExtend={(r) => setStay({ r, add: daysToCatchUp(r) })} onFlag={flagIt} />
          ) : spots ? (
            <Spots rows={rows} counts={p.lotCounts} lots={lots} filtered={shown !== "all" || !!q.trim()} selected={open} onSelect={(id) => setOpen(open === id ? null : id)} />
          ) : (
            <ParkedList rows={rows} now={p.now} sort={sort} onSort={setSort} selected={open} onSelect={(id) => setOpen(open === id ? null : id)} onCheckOut={checkOut} narrow={!!car} />
          )}
        </section>

        {car && (
          <CarPanel key={car.id} r={car} now={p.now} counts={p.lotCounts} owedDays={activeFlag(car) === "overstayed" ? daysToCatchUp(car) : 0} onClose={() => setOpen(null)}
            onCheckOut={() => checkOut(car)}
            onStay={() => setStay({ r: car, add: activeFlag(car) ? daysToCatchUp(car) : 0 })}
            onRemoveFlag={() => run(removeFlag(car), "Flag removed. The car no longer counts.", { undo: () => undoTo(car) })}
            onMove={(lot) => run(moveToLot(car, lot), `${car.license_plate} moved to ${lotName(lot)}.`)} />
        )}
      </div>

      <UpdateStayDialog record={stay?.r ?? null} presetAdd={stay?.add ?? 0} onClose={() => setStay(null)} onSaved={() => { p.reload(); older.reload(); }} />
    </div>
  );
}

/** Nothing to show in this tab. If the search finds the car in another tab, offer to go there. */
function NoCars({ tab, searching, looking, filtered, lists, onGo, onClear }: {
  tab: Tab; searching: boolean; looking: boolean; filtered: boolean; lists: Record<Tab, ParkingRecord[]>; onGo: (t: Tab) => void; onClear: () => void;
}) {
  const other = searching ? (["all", "arriving", "left"] as const).filter((t) => t !== tab && lists[t].length > 0) : [];
  const nothing: Record<Tab, string> = {
    all: "No cars in the lots", overstayed: "No overstayed cars", unregistered: "Every car is registered", nolot: "Every car has a lot",
    today: "Nobody else is due out today", arriving: "No reservations coming up", left: "No cars left in the last 24 hours",
  };
  return (
    <div className="border-t border-slate-200">
      <EmptyState icon={<CarFront />} title={searching ? (looking ? "Looking..." : "No car found here") : nothing[tab]}
        text={other.length ? "Your search matches cars in another list." : searching ? "Check the plate or name." : undefined}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {other.map((t) => <button key={t} type="button" className="btn-primary" onClick={() => onGo(t)}>{TABS.find((x) => x.id === t)!.label} ({lists[t].length})</button>)}
            {(searching || filtered) && <button type="button" className="btn-secondary" onClick={onClear}>Show all cars</button>}
          </div>
        } />
    </div>
  );
}

/** While searching: cars that left at any time, by plate or name. `cars` is null when not searching. */
function useOlderCars(q: string) {
  const term = q.trim().replace(/[,()%*\\"]/g, " ").trim();
  const [state, setState] = useState<{ cars: ParkingRecord[] | null; failed: boolean; looking: boolean }>({ cars: null, failed: false, looking: false });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (term.length < 2) { setState({ cars: null, failed: false, looking: false }); return; }
    let gone = false;
    setState((s) => ({ ...s, looking: true }));
    const t = setTimeout(async () => {
      const { data, error } = await supabaseBrowser().from("parking_records").select("*")
        .or(`guest_name.ilike."%${term}%",license_plate.ilike."%${term}%"`)
        .in("status", ["parked", "checked_out"]).order("arrival_at", { ascending: false }).limit(60);
      if (gone) return;
      setState(error
        ? { cars: null, failed: true, looking: false }
        : { cars: (data as ParkingRecord[]).filter((r) => liveStatus(r, Date.now()) !== "parked").slice(0, 20), failed: false, looking: false });
    }, 250);
    return () => { gone = true; clearTimeout(t); };
  }, [term, again]);
  return { ...state, reload: () => setAgain((n) => n + 1) };
}

function DashboardSkeleton() {
  return (
    <div className="space-y-5" data-wide aria-busy="true" aria-label="Loading">
      <div className="skeleton h-56" />
      <div className="skeleton h-96" />
    </div>
  );
}
