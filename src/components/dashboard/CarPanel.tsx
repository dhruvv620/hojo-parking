"use client";

import Link from "next/link";
import { useEffect } from "react";
import { FlagOff, X } from "lucide-react";
import { rateOf } from "@/lib/rate";
import { LOTS, lotFits, recordLot, vehicleLabel, type LotId } from "@/lib/lots";
import { fmtDateTime, fmtDuration } from "@/lib/time";
import { activeFlag, carLabel, originLabel, overBy, type ParkingRecord } from "@/lib/types";
import { LotChip, LotDot, Plate } from "@/components/ui/bits";

/** One parked car, next to the list (slides over the page on phones and tablets). */
export function CarPanel({ r, now, counts, owedDays, onClose, onCheckOut, onStay, onRemoveFlag, onMove }: {
  r: ParkingRecord; now: number; counts: Record<LotId, number>; owedDays: number;
  onClose: () => void; onCheckOut: () => void; onStay: () => void; onRemoveFlag: () => void; onMove: (l: LotId) => void;
}) {
  const flag = activeFlag(r);
  const lot = recordLot(r);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("[role=dialog],[role=alertdialog],[role=menu],[role=listbox]")) onClose(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const rows: [string, React.ReactNode][] = [
    ["Parked in", <LotChip key="lot" lot={lot} />],
    ["Checked in", fmtDateTime(r.arrival_at)],
    ["Leaves", flag === "unregistered" ? "Not known" : flag ? `Was due ${fmtDateTime(r.checkout_at)}` : fmtDateTime(r.checkout_at)],
    ...(flag ? [] : [["Time left", fmtDuration(new Date(r.checkout_at).getTime() - now)] as [string, React.ReactNode]]),
    ...(r.phone ? [["Phone", <a key="tel" href={`tel:${r.phone}`} className="text-brand-700 hover:underline">{r.phone}</a>] as [string, React.ReactNode]] : []),
    ...(r.booking_site ? [["Booked on", r.booking_site] as [string, React.ReactNode]] : []),
    ...(r.confirmation_number ? [["Confirmation", `#${r.confirmation_number}`] as [string, React.ReactNode]] : []),
    ...(r.room_number ? [["Room", r.room_number] as [string, React.ReactNode]] : []),
    ["Came in as", originLabel(r)],
  ];
  return (
    <>
      <div className="fixed inset-0 z-40 animate-fade bg-slate-900/40 fixed-colors xl:hidden" onClick={onClose} aria-hidden />
      <aside aria-label={`${r.license_plate} details`}
        className="card fixed inset-x-0 bottom-0 z-50 max-h-[88dvh] animate-rise overflow-y-auto rounded-b-none p-5 pb-8 md:inset-y-0 md:left-auto md:right-0 md:max-h-none md:w-[380px] md:rounded-none xl:sticky xl:inset-auto xl:top-5 xl:z-auto xl:max-h-[calc(100dvh-2.5rem)] xl:w-auto xl:animate-none xl:rounded-xl xl:pb-5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Plate plate={r.license_plate} state={r.plate_state} />
            <h2 className="mt-2.5 break-words text-[21px] font-bold leading-tight tracking-tight">{r.guest_name}</h2>
            <p className="text-slate-600">{carLabel(r)}</p>
          </div>
          <button type="button" className="btn-secondary btn-icon btn-sm shrink-0" onClick={onClose} aria-label="Close"><X /></button>
        </div>

        {flag === "overstayed" && (
          <p className="mt-3.5 rounded-lg bg-red-50 px-3 py-2.5 text-sm font-semibold text-red-700">
            Overstayed: {overBy(r, now)}. ${+(owedDays * rateOf(r)).toFixed(2)} to extend {owedDays} day{owedDays === 1 ? "" : "s"}.
          </p>
        )}
        {flag === "unregistered" && <p className="mt-3.5 rounded-lg bg-violet-50 px-3 py-2.5 text-sm font-semibold text-violet-700">Nobody checked this car in. Add the guest to register it.</p>}
        {!lotFits(lot, r.vehicle_type) && <p className="mt-3.5 rounded-lg bg-amber-50 px-3 py-2.5 text-sm font-semibold text-amber-800">Wrong lot for {vehicleLabel(r.vehicle_type)}.</p>}

        <dl className="my-4 space-y-2 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4"><dt className="shrink-0 text-slate-600">{k}</dt><dd className="min-w-0 break-words text-right font-semibold">{v}</dd></div>
          ))}
        </dl>
        {r.notes && <p className="mb-4 whitespace-pre-wrap break-words rounded-lg bg-slate-100 px-3 py-2.5 text-sm text-slate-700">{r.notes}</p>}

        <div className="grid gap-2">
          {flag === "unregistered"
            ? <Link href={`/cars/${r.id}`} className="btn-primary">Add guest details</Link>
            : <button type="button" className="btn-primary" onClick={onStay}>{flag ? "Extend stay" : "Update stay"}</button>}
          <button type="button" className="btn-secondary" onClick={onCheckOut}>Check out</button>
          {flag !== "unregistered" && <Link href={`/cars/${r.id}`} className="btn-ghost">Edit details</Link>}
          {flag === "overstayed" && <button type="button" className="btn-ghost" onClick={onRemoveFlag}><FlagOff /> Remove overstayed flag</button>}
        </div>

        <h3 className="mb-2.5 mt-4 border-t border-slate-200 pt-4 font-bold">Move to</h3>
        <div className="grid grid-cols-2 gap-2">
          {LOTS.filter((l) => l.id !== lot).map((l) => {
            const free = l.capacity === null ? null : l.capacity - counts[l.id];
            return (
              <button key={l.id} type="button" onClick={() => onMove(l.id)} disabled={l.id === "lot1" && free !== null && free <= 0} aria-label={`Move to ${l.name}`}
                className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-2.5 text-left text-[13px] font-semibold transition-colors hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
                <LotDot lot={l.id} /> {l.name}
                {free !== null && <span className={`ml-auto text-xs font-bold ${free <= 0 ? "text-red-700" : "text-emerald-700"}`}>{free <= 0 ? "Full" : free}</span>}
              </button>
            );
          })}
        </div>
      </aside>
    </>
  );
}
