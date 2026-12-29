"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ArrowLeft, Printer } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { DAILY_RATE, HOTEL_NAME } from "@/lib/config";
import { lotName, recordLot, vehicleLabel } from "@/lib/lots";
import { PAYMENT_METHODS, carLabel, leftAt, liveStatus, type ParkingRecord, type StayChange } from "@/lib/types";

const HOTEL = {
  name: `${HOTEL_NAME} by Wyndham`,
  address: "4120 E Van Buren St, Phoenix, AZ 85008",
  phone: "602-275-5746",
};

const money = (n: number) => `$${n.toFixed(2)}`;
const date = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "-";
const dateTime = (d: string | null | undefined) =>
  d ? new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "-";

/** The rate typed for a stay is kept on this computer, so printing it again gives the same receipt. */
const rateKey = (id: string) => `hojo.receipt.rate.${id}`;

/** Printable receipt for one stay: days x the rate per day staff type here. Print or "Save as PDF" from the browser. */
export default function ReceiptPage() {
  const { id } = useParams<{ id: string }>();
  const [r, setR] = useState<ParkingRecord | null>(null);
  const [changes, setChanges] = useState<StayChange[]>([]);
  const [missing, setMissing] = useState(false);
  const [rate, setRateState] = useState(DAILY_RATE.toFixed(2));
  useEffect(() => { try { const v = localStorage.getItem(rateKey(id)); if (v) setRateState(v); } catch { /* storage blocked */ } }, [id]);
  const setRate = (v: string) => {
    setRateState(v);
    try { if (v && Number(v) !== DAILY_RATE) localStorage.setItem(rateKey(id), v); else localStorage.removeItem(rateKey(id)); } catch { /* storage blocked */ }
  };

  useEffect(() => {
    const sb = supabaseBrowser();
    sb.from("parking_records").select("*").eq("id", id).maybeSingle().then(({ data }: { data: ParkingRecord | null }) => {
      if (!data) setMissing(true);
      else setR(data);
    });
    sb.from("stay_changes").select("*").eq("record_id", id).order("changed_at")
      .then(({ data }: { data: StayChange[] | null }) => setChanges(data ?? []));
  }, [id]);

  if (missing) return <p className="py-20 text-center text-slate-500">Record not found.</p>;
  if (!r) return <div className="mx-auto max-w-2xl"><div className="skeleton h-96 rounded-2xl" /></div>;

  const perDay = rate.trim() === "" || Number.isNaN(Number(rate)) ? null : Number(rate);
  const total = perDay === null ? null : perDay * r.days;
  // what staff recorded as paid, only to point out a different total
  const recorded = r.amount_paid == null ? null
    : Number(r.amount_paid) + changes.filter((c) => c.payment === "paid" && c.amount).reduce((s, c) => s + Number(c.amount), 0);
  const method = PAYMENT_METHODS.find((m) => m.id === r.payment_method)?.label;
  const s = liveStatus(r, Date.now());
  const ended = s === "auto_out" || s === "checked_out";
  const receiptNo = `R-${r.id.replace(/-/g, "").slice(-8).toUpperCase()}`;
  const car = carLabel(r);
  const vehicle = [vehicleLabel(r.vehicle_type), car !== "Car details not entered" ? car : null].filter(Boolean).join(" · ") || "-";

  return (
    <div className="mx-auto max-w-2xl">
      <div className="mb-4 flex flex-wrap items-center gap-2 print:hidden">
        <Link href={`/cars/${r.id}`} className="group inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 transition hover:text-brand-700">
          <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" /> Back to {r.guest_name}
        </Link>
        <button className="btn-primary ml-auto" disabled={total === null} onClick={() => window.print()}><Printer /> Print or save as PDF</button>
      </div>

      <div className="card mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 p-4 print:hidden sm:px-5">
        <label htmlFor="rate" className="font-semibold">Rate per day</label>
        <div className="relative w-32">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">$</span>
          <input id="rate" inputMode="decimal" autoComplete="off" className="input !pl-7 font-semibold" value={rate}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setRate(e.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1").replace(/(\.\d\d)\d+/, "$1").slice(0, 7))}
            onBlur={() => { if (perDay !== null) setRate(perDay.toFixed(2)); }} />
        </div>
        <span className="text-slate-600">× {r.days} day{r.days === 1 ? "" : "s"} = <b className="text-slate-900">{total === null ? "-" : money(total)}</b></span>
        {Number(rate) !== DAILY_RATE && <button type="button" className="btn-ghost btn-sm" onClick={() => setRate(DAILY_RATE.toFixed(2))}>Back to {money(DAILY_RATE)}</button>}
        {recorded !== null && total !== null && Math.abs(recorded - total) > 0.004 && (
          <p className="w-full text-sm text-amber-800">This stay has {money(recorded)} saved as paid. The receipt will say {money(total)}.</p>
        )}
      </div>

      <article className="receipt card p-6 sm:p-10 print:border-0 print:p-0 print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-6">
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt={HOTEL.name} className="logo-pill h-14 w-auto" />
            <p className="mt-2 text-xs leading-relaxed text-slate-500">{HOTEL.address}<br />{HOTEL.phone}</p>
          </div>
          <div className="sm:text-right">
            <h1 className="text-2xl font-extrabold tracking-tight">Parking receipt</h1>
            <p className="mt-1 font-mono text-sm text-slate-600">{receiptNo}</p>
            <p className="text-xs text-slate-500">Issued {dateTime(new Date().toISOString())}</p>
          </div>
        </header>

        <section className="grid gap-x-6 gap-y-1.5 border-b border-slate-200 py-6 text-sm sm:grid-cols-2">
          <dl className="space-y-1.5">
            <Row label="Guest" value={r.guest_name} />
            {r.phone && <Row label="Phone" value={r.phone} />}
            {r.room_number && <Row label="Room" value={r.room_number} />}
            {r.confirmation_number && <Row label="Confirmation #" value={r.confirmation_number} />}
          </dl>
          <dl className="space-y-1.5">
            <Row label="Plate" value={`${r.license_plate}${r.plate_state ? ` (${r.plate_state})` : ""}`} />
            <Row label="Vehicle" value={vehicle} />
            <Row label="Lot" value={lotName(recordLot(r))} />
          </dl>
        </section>

        <section className="grid grid-cols-3 gap-4 border-b border-slate-200 py-6">
          <Stat label="Check-in" value={dateTime(r.arrival_at)} />
          <Stat label={ended ? "Checked out" : "Check-out"} value={dateTime(ended ? leftAt(r) : r.checkout_at)} />
          <Stat label="Days" value={`${r.days} day${r.days === 1 ? "" : "s"}`} />
        </section>

        <section className="py-6">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                <th className="pb-2 font-semibold">Description</th>
                <th className="pb-2 text-right font-semibold">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="py-2.5 pr-3">
                  Parking, {date(r.arrival_at)} to {date(r.checkout_at)}
                  <span className="block text-slate-500">{r.days} day{r.days === 1 ? "" : "s"} × {perDay === null ? "-" : money(perDay)} per day</span>
                </td>
                <td className="py-2.5 text-right align-top tabular-nums">{total === null ? "-" : money(total)}</td>
              </tr>
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-300">
                <td className="pt-3 text-base font-bold">Total</td>
                <td className="pt-3 text-right text-base font-extrabold tabular-nums">{total === null ? "-" : money(total)}</td>
              </tr>
              {method && <tr><td colSpan={2} className="pt-1 text-xs text-slate-500">Paid by {method.toLowerCase()}</td></tr>}
            </tfoot>
          </table>
        </section>

        <footer className="border-t border-slate-200 pt-6 text-center text-xs text-slate-500">
          Thank you for staying with {HOTEL.name}. Questions? Call {HOTEL.phone}.
        </footer>
      </article>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-3">
      <dt className="w-28 shrink-0 text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words font-semibold">{value}</dd>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wider text-slate-500">{label}</div>
      <div className="mt-0.5 text-sm font-semibold">{value}</div>
    </div>
  );
}
