"use client";

import Link from "next/link";
import { useMemo } from "react";
import { LOT_CAPACITY } from "@/lib/config";
import { LOTS, lotFits, recordLot, vehicleLabel, type LotId } from "@/lib/lots";
import type { SortKey } from "@/lib/sort";
import { DAY, fmtDateTime, fmtDay, fmtDuration, fmtTime, sameDay, startOfDay } from "@/lib/time";
import { activeFlag, carLabel, liveStatus, overBy, UNREGISTERED_NAME, type ParkingRecord } from "@/lib/types";
import { LotChip, Plate } from "@/components/ui/bits";
import { SortHeader } from "@/components/ui/SortHeader";

const TH = "px-3 py-2.5 first:pl-5 last:pr-5";
const TD = "px-3 py-2.5 first:pl-5 last:pr-5";
const HEAD = "border-y border-slate-200 bg-slate-50 text-left text-[13px] font-semibold text-slate-600";
const CARD = "grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5 border-t border-slate-200 px-4 py-3.5 text-left";

/** When a parked car leaves: the time, and how long that is (or what is wrong). */
function Leaves({ r, now }: { r: ParkingRecord; now: number }) {
  const flag = activeFlag(r);
  if (flag === "unregistered") return <><div>No leaving time</div><div className="text-[13px] font-semibold text-violet-700">Not registered</div></>;
  if (flag) return <><div>Was due {fmtDateTime(r.checkout_at)}</div><div className="text-[13px] font-semibold text-red-700">Overstayed, {overBy(r, now)}</div></>;
  const left = new Date(r.checkout_at).getTime() - now;
  const today = sameDay(r.checkout_at, new Date(now));
  return <><div>{today ? `Today, ${fmtTime(r.checkout_at)}` : fmtDateTime(r.checkout_at)}</div><div className={`text-[13px] ${today ? "font-semibold text-amber-700" : "text-slate-500"}`}>in {fmtDuration(left)}</div></>;
}

function Guest({ r }: { r: ParkingRecord }) {
  return <><div className="font-semibold text-slate-900">{r.guest_name}</div><div className="text-[13px] text-slate-500">{carLabel(r)}</div></>;
}

/** Cars in the lots. Click one to open it. */
export function ParkedList({ rows, now, sort, onSort, selected, onSelect, onCheckOut, narrow }: {
  rows: ParkingRecord[]; now: number; sort: SortKey; onSort: (k: SortKey) => void; selected: string | null; onSelect: (id: string) => void; onCheckOut: (r: ParkingRecord) => void; /** A car is open next to the list: its panel has the buttons. */ narrow: boolean;
}) {
  const wrongLot = (r: ParkingRecord) => !lotFits(recordLot(r), r.vehicle_type) && <div className="text-[13px] font-semibold text-amber-700">Wrong lot for {vehicleLabel(r.vehicle_type)}</div>;
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full">
          <thead className={HEAD}>
            <tr>
              <th className={TH}>Plate</th>
              <SortHeader className={TH} label="Guest" sort={sort} onSort={onSort} first="name_asc" second="name_desc" />
              <SortHeader className={TH} label="Lot" sort={sort} onSort={onSort} first="lot" />
              <SortHeader className={TH} label="Leaves" sort={sort} onSort={onSort} first="leaves_asc" second="leaves_desc" />
              <th className={`${TH} ${narrow ? "xl:hidden" : ""}`}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map((r) => (
              <tr key={r.id} onClick={() => onSelect(r.id)} className={`cursor-pointer transition-colors ${selected === r.id ? "bg-brand-50" : "hover:bg-slate-50"}`}>
                <td className={TD}><button type="button" aria-label={`Open ${r.license_plate}`} aria-expanded={selected === r.id} className="rounded-md"><Plate plate={r.license_plate} state={r.plate_state} /></button></td>
                <td className={TD}><Guest r={r} /></td>
                <td className={TD}><LotChip lot={recordLot(r)} />{wrongLot(r)}</td>
                <td className={`${TD} whitespace-nowrap`}><Leaves r={r} now={now} /></td>
                <td className={`${TD} text-right ${narrow ? "xl:hidden" : ""}`}>
                  <button type="button" className="btn-secondary btn-sm" aria-label={`Check out ${r.guest_name === UNREGISTERED_NAME ? r.license_plate : r.guest_name}`}
                    onClick={(e) => { e.stopPropagation(); onCheckOut(r); }}>Check out</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="md:hidden">
        {rows.map((r) => (
          <li key={r.id}>
            <button type="button" className={`${CARD} active:bg-slate-100`} onClick={() => onSelect(r.id)}>
              <span className="min-w-0"><Guest r={r} /></span>
              <Plate plate={r.license_plate} state={r.plate_state} />
              <span className="text-sm"><LotChip lot={recordLot(r)} />{wrongLot(r)}</span>
              <span className="text-right text-sm"><Leaves r={r} now={now} /></span>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Reservations by day. They take a spot only after "Guest arrived". */
export function ArrivingList({ upcoming, all, parked, now, onArrived }: {
  /** Shown in the list. */ upcoming: ParkingRecord[]; /** Every reservation, for the free-spot guess. */ all: ParkingRecord[]; parked: ParkingRecord[]; now: number; onArrived: (r: ParkingRecord) => void;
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

  /** Rough guess of how many Lot 1 spots will be free when that day starts. */
  function forecast(day: number) {
    const dayStart = day === today ? now : day;
    const still = parked.filter((r) => recordLot(r) === "lot1" && (activeFlag(r) || new Date(r.checkout_at).getTime() > dayStart)).length;
    const earlier = all.filter((r) => {
      const a = Math.max(now, new Date(r.arrival_at).getTime());
      return startOfDay(a).getTime() < day && a + r.days * DAY > dayStart;
    }).length;
    const arriving = all.filter((r) => Math.max(today, startOfDay(new Date(r.arrival_at)).getTime()) === day).length;
    const free = Math.max(0, LOT_CAPACITY - Math.min(LOT_CAPACITY, still + earlier));
    return { free, overflow: Math.max(0, arriving - free) };
  }

  return (
    <>
      {groups.map(([day, list]) => {
        const f = forecast(day);
        return (
          <section key={day}>
            <div className="flex flex-wrap items-center justify-between gap-x-4 border-y border-slate-200 bg-slate-50 px-4 py-2.5 text-sm sm:px-5">
              <h3 className="font-bold">{day === today ? "Today" : day === today + DAY ? "Tomorrow" : fmtDay(new Date(day))} <span className="font-normal text-slate-500">{list.length} car{list.length === 1 ? "" : "s"}</span></h3>
              <span className={f.overflow > 0 ? "font-semibold text-amber-700" : "text-slate-600"}>
                {f.overflow > 0 ? `About ${f.overflow} may not fit in Lot 1` : `About ${f.free} spot${f.free === 1 ? "" : "s"} free in Lot 1`}
              </span>
            </div>
            <ul className="divide-y divide-slate-200">
              {list.map((r) => {
                const late = new Date(r.arrival_at).getTime() < now;
                return (
                  <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-3 sm:px-5 md:grid-cols-[170px_minmax(0,1.4fr)_minmax(0,1fr)_auto]">
                    <Link href={`/cars/${r.id}`} aria-label={`Open ${r.license_plate}`} className="justify-self-end rounded-md max-md:order-2 md:justify-self-start"><Plate plate={r.license_plate} state={r.plate_state} /></Link>
                    <Link href={`/cars/${r.id}`} className="min-w-0 max-md:order-1"><Guest r={r} />{r.confirmation_number && <span className="text-[13px] text-slate-500">#{r.confirmation_number}</span>}</Link>
                    <div className="max-md:order-3">
                      <div className={late ? "font-semibold text-amber-700" : ""}>{late ? "Expected " : ""}{late && !sameDay(r.arrival_at, new Date(now)) ? fmtDateTime(r.arrival_at) : fmtTime(r.arrival_at)}</div>
                      <div className="text-[13px] text-slate-500">{r.days} day{r.days === 1 ? "" : "s"}</div>
                    </div>
                    <div className="justify-self-end max-md:order-4">
                      {day === today
                        ? <button type="button" className="btn-primary btn-sm" onClick={() => onArrived(r)}>Guest arrived</button>
                        : <Link href={`/cars/${r.id}`} className="btn-secondary btn-sm">Open</Link>}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </>
  );
}

/** Cars that left, with the lot they left from. */
export function LeftList({ rows, now, onExtend, onFlag }: {
  rows: ParkingRecord[]; now: number; onExtend: (r: ParkingRecord) => void; onFlag: (r: ParkingRecord) => void;
}) {
  const how = (r: ParkingRecord) => {
    const auto = liveStatus(r, now) === "auto_out", at = auto ? r.checkout_at : r.checked_out_at!;
    return <><div>{sameDay(at, new Date(now)) ? `Today, ${fmtTime(at)}` : fmtDateTime(at)}</div><div className="text-[13px] text-slate-500">{auto ? "Time ended" : "Checked out by staff"}</div></>;
  };
  const buttons = (r: ParkingRecord) => (
    <>
      <button type="button" className="btn-secondary btn-sm" onClick={() => onExtend(r)} aria-label={`Extend ${r.guest_name}`}>Extend</button>
      <button type="button" className="btn-secondary btn-sm !text-red-700" onClick={() => onFlag(r)} aria-label={`Mark ${r.guest_name} as overstayed`}>Mark overstayed</button>
    </>
  );
  return (
    <>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full">
          <thead className={HEAD}><tr>{["Plate", "Guest", "Left from", "Left at"].map((h) => <th key={h} className={TH}>{h}</th>)}<th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody className="divide-y divide-slate-200">
            {rows.map((r) => (
              <tr key={r.id} className="transition-colors hover:bg-slate-50">
                <td className={TD}><Link href={`/cars/${r.id}`} aria-label={`Open ${r.license_plate}`} className="rounded-md"><Plate plate={r.license_plate} state={r.plate_state} /></Link></td>
                <td className={TD}><Link href={`/cars/${r.id}`} className="hover:underline"><Guest r={r} /></Link></td>
                <td className={TD}><LotChip lot={recordLot(r)} /></td>
                <td className={`${TD} whitespace-nowrap`}>{how(r)}</td>
                <td className={TD}><div className="flex justify-end gap-2">{buttons(r)}</div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="md:hidden">
        {rows.map((r) => (
          <li key={r.id} className={CARD}>
            <Link href={`/cars/${r.id}`} className="min-w-0"><Guest r={r} /></Link>
            <Plate plate={r.license_plate} state={r.plate_state} />
            <span className="text-sm"><span className="block text-[13px] text-slate-500">Left from</span><LotChip lot={recordLot(r)} /></span>
            <span className="text-right text-sm">{how(r)}</span>
            <span className="col-span-2 mt-1 flex gap-2">{buttons(r)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

/** Every spot as a small tile, lot by lot. */
export function Spots({ rows, counts, lots, filtered, selected, onSelect }: {
  rows: ParkingRecord[]; counts: Record<LotId, number>; lots: LotId[]; /** Only some cars are shown: leave out the empty spots. */ filtered: boolean; selected: string | null; onSelect: (id: string) => void;
}) {
  const noLot = rows.filter((r) => !recordLot(r));
  const groups = [
    ...LOTS.filter((l) => !lots.length || lots.includes(l.id)).map((l) => ({ id: l.id as string, name: l.name, color: l.color, cars: rows.filter((r) => recordLot(r) === l.id), free: l.capacity === null ? null : Math.max(0, l.capacity - counts[l.id]) })),
    { id: "none", name: "Needs a lot", color: "#b45309", cars: noLot, free: null },
  ].filter((g) => g.cars.length > 0 || (g.free !== null && !filtered));
  return (
    <div className="space-y-5 border-t border-slate-200 px-4 py-4 sm:px-5">
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-slate-600">
        <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-[3px] bg-red-600" /> Overstayed</span>
        <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-[3px] bg-violet-600" /> Not registered</span>
      </div>
      {groups.map((g) => (
        <section key={g.id} aria-label={`${g.name} spots`}>
          <h3 className="text-[17px] font-bold">{g.name} <span className="text-[13px] font-normal text-slate-500">{filtered ? `${g.cars.length} shown` : `${g.cars.length} parked${g.free !== null ? `, ${g.free} empty` : ""}`}</span></h3>
          <div className="mt-2 grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-1.5">
            {g.cars.map((r) => {
              const flag = activeFlag(r);
              const c = flag === "overstayed" ? "var(--color-red-600)" : flag ? "var(--color-violet-600)" : g.color;
              return (
                <button key={r.id} type="button" onClick={() => onSelect(r.id)} aria-label={`${r.license_plate}, ${r.guest_name}${flag === "overstayed" ? ", overstayed" : ""}`}
                  className={`h-[52px] overflow-hidden rounded-md border-l-4 px-2 text-left leading-tight transition-[filter] hover:brightness-95 ${selected === r.id ? "outline-2 outline-offset-1 outline-brand-600" : ""}`}
                  style={{ borderColor: c, background: `color-mix(in srgb, ${c} 14%, var(--surface, #fff))` }}>
                  <span className="block truncate text-[13px] font-bold">{r.license_plate}</span>
                  <span className="block truncate text-xs text-slate-600">{r.guest_name === UNREGISTERED_NAME ? r.make ?? "Unknown" : r.guest_name.split(" ")[0]}</span>
                </button>
              );
            })}
            {!filtered && g.free !== null && Array.from({ length: g.free }, (_, i) => <div key={i} className="flex h-[52px] items-center justify-center rounded-md border-[1.5px] border-dashed border-slate-300 text-xs text-slate-500">Empty</div>)}
          </div>
        </section>
      ))}
    </div>
  );
}
