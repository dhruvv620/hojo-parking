"use client";

import { useId, useRef, useState } from "react";
import {
  BedDouble, CalendarRange, ChevronDown, CalendarCheck, CalendarClock, Check, CircleAlert, DoorOpen, Globe,
  Hash, Info, LoaderCircle, LogIn, Minus, Phone, Plus, RectangleHorizontal, Sparkles,
  TriangleAlert, UserRound, X, Banknote, CreditCard, Ellipsis,
} from "lucide-react";
import { LotDot, SectionTitle } from "./ui/bits";
import { DatePicker } from "./ui/DatePicker";
import { LotMapCard, type OtherPin, type Pin } from "./LotMap";
import { LOTS, VEHICLES, fullLots, lotById, lotFits, lotName, lotOrderFor, normalizeLot, recordLot, suggestLot, type LotId, type VehicleType } from "@/lib/lots";
import { useLotsFull } from "@/lib/useLotsFull";
import { supabaseBrowser } from "@/lib/supabase/client";
import { DAILY_RATE, LOT_CAPACITY } from "@/lib/config";
import { noRateColumn, rateOf, rateValue } from "@/lib/rate";
import { RateInput } from "./RateInput";
import { PAYMENT_METHODS, UNREGISTERED_NAME, activeFlag, isLotFullError, liveStatus, saveError, type ParkingRecord, type PaymentMethod, type Source } from "@/lib/types";
import { addDays, fmtDateTime, fmtTime, fromLocalInput, toLocalInput } from "@/lib/time";
import { CustomerSuggest, type Customer } from "./CustomerSuggest";
import { SiteInput } from "./SiteInput";
import { useBookingSites } from "@/lib/useBookingSites";

const PAY_ICON: Record<PaymentMethod, React.ReactNode> = {
  cash: <Banknote />, card: <CreditCard />, online: <Globe />, other: <Ellipsis />,
};

type Props = {
  /** The record being edited. Leave out to add a new car. */
  record?: ParkingRecord;
  /** How many cars are inside the fence right now. */
  insideCount: number;
  /** Cars in each lot right now (flagged ones included). */
  lotCounts?: Partial<Record<LotId, number>>;
  onSaved: (r: ParkingRecord, note?: string) => void;
  /** Edit mode: opens the Update stay pop-up instead of editing days here. */
  onUpdateStay?: () => void;
  /** Other parked cars' map pins, shown as faint dots. */
  otherPins?: OtherPin[];
};

export function CarForm({ record, insideCount, lotCounts = {}, onSaved, onUpdateStay, otherPins = [] }: Props) {
  const isNew = !record;
  // found in the lot, nobody checked it in: typing a name here registers it
  const isUnregistered = !!record && activeFlag(record) === "unregistered";
  const wasInside =
    !!record && record.status === "parked" && record.location === "inside" &&
    liveStatus(record, Date.now()) === "parked";
  // Inside spots this car could take. A car already inside keeps its spot.
  const lotFull = insideCount >= LOT_CAPACITY && !wasInside;
  // lots this car can't be suggested: every spot taken
  const full = fullLots({ ...lotCounts, lot1: lotFull ? LOT_CAPACITY : 0 });

  // Add Car: check-in is "now" until staff pick another date (earlier to backfill, later for a reservation)
  const [arrivalPicked, setArrivalPicked] = useState(!!record);
  const bookingSites = useBookingSites().names;
  const [f, setF] = useState({
    guest_name: isUnregistered && record.guest_name === UNREGISTERED_NAME ? "" : record?.guest_name ?? "",
    confirmation_number: record?.confirmation_number ?? "",
    booking_site: record?.booking_site ?? "",
    phone: record?.phone ?? "",
    room_number: record?.room_number ?? "",
    source: (record?.source ?? "walk_in") as Source,
    license_plate: record?.license_plate ?? "",
    plate_state: record?.plate_state ?? "",
    make: record?.make ?? "",
    model: record?.model ?? "",
    color: record?.color ?? "",
    lot: (record ? recordLot(record) : suggestLot(null, full)) as LotId | null,
    vehicle_type: (record?.vehicle_type ?? null) as VehicleType | null,
    arrival: toLocalInput(record?.arrival_at ?? new Date()),
    days: record?.days ?? 1,
    notes: record?.notes ?? "",
    rate: rateOf(record).toFixed(2),
    amount_paid: record?.amount_paid != null ? String(record.amount_paid) : "",
    payment_method: (record?.payment_method ?? null) as PaymentMethod | null,
    spot: (record?.spot_x != null && record?.spot_y != null
      ? { map: normalizeLot(record.spot_map) ?? recordLot(record) ?? "lot1", x: Number(record.spot_x), y: Number(record.spot_y) }
      : null) as Pin | null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullRetry, setFullRetry] = useState(false);
  const { full: lotsFull } = useLotsFull();
  // once staff pick a lot by hand, changing the vehicle type no longer moves it
  const [lotTouched, setLotTouched] = useState(!!record);
  // which field the look-up drop-down is showing under (Add Car only)
  const [lookup, setLookup] = useState<null | "guest_name" | "license_plate" | "confirmation_number">(null);
  const [picked, setPicked] = useState<string | null>(null);
  const lookupInput = useRef<HTMLInputElement | null>(null);

  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((s) => ({ ...s, [k]: v }));

  function chooseVehicle(v: VehicleType) {
    setF((s) => ({ ...s, vehicle_type: v, ...(lotTouched ? {} : { lot: suggestLot(v, full) }) }));
  }
  function chooseLot(l: LotId) {
    setLotTouched(true);
    // a pin on another lot's picture no longer makes sense
    setF((s) => ({ ...s, lot: l, spot: s.spot && s.spot.map !== l ? null : s.spot }));
  }
  function choosePin(p: Pin | null) {
    if (p && p.map !== f.lot) setLotTouched(true);
    setF((s) => ({ ...s, spot: p, ...(p ? { lot: p.map } : {}) }));
  }

  function pickCustomer(c: Customer) {
    if (c.vehicle_type) chooseVehicle(c.vehicle_type);
    setF((s) => ({
      ...s,
      guest_name: c.guest_name,
      phone: c.phone ?? s.phone,
      license_plate: c.license_plate,
      plate_state: c.plate_state ?? "",
      make: c.make ?? "",
      model: c.model ?? "",
      color: c.color ?? "",
    }));
    setPicked(`${c.guest_name} (${c.license_plate})`);
    setLookup(null);
  }

  /** Props that turn a field into a look-up box on the Add Car form. */
  const lookupProps = (k: "guest_name" | "license_plate" | "confirmation_number") =>
    isNew
      ? {
          onFocus: () => setLookup(k),
          onBlur: () => setTimeout(() => setLookup((cur) => (cur === k ? null : cur)), 150),
          inputRef: lookup === k ? lookupInput : undefined,
          suggest: lookup === k ? (
            <CustomerSuggest query={f[k]} onPick={pickCustomer} inputRef={lookupInput} onClose={() => setLookup(null)} />
          ) : null,
        }
      : {};

  const arrivalIso = isNew && !arrivalPicked ? new Date().toISOString() : fromLocalInput(f.arrival);
  // a check-in more than 15 minutes ahead is saved as a reservation
  const isFuture = isNew ? new Date(arrivalIso).getTime() > Date.now() + 15 * 60_000 : record.status === "reserved";
  const isBackfill = isNew && arrivalPicked && new Date(arrivalIso).getTime() < Date.now() - 15 * 60_000;
  const days = Math.max(1, Math.min(365, Number(f.days) || 1));
  const checkout = addDays(arrivalIso, days);
  // price of the stay and what is still to collect
  const rate = rateValue(f.rate) ?? DAILY_RATE;
  const price = days * rate;
  const paidNow = f.amount_paid.trim() === "" ? null : Number(f.amount_paid) || 0;
  const toCollect = Math.max(0, price - (paidNow ?? 0));
  const fullyPaid = paidNow != null && toCollect === 0;
  const usd = (n: number) => "$" + n.toFixed(2);
  // If Lot 1 fills up while this form is open, move the car to the next open lot (Lot 3, then outside the fence).
  const nextLot = suggestLot(f.vehicle_type, ["lot1", ...full]);
  const lot: LotId | null = f.lot === "lot1" && lotFull ? nextLot : f.lot;
  const lotInfo = lotById(lot);
  // Lots 2 and 3 can go over: staff get a warning, not a stop
  const lotCars = lot ? lotCounts[lot] ?? 0 : 0;
  const overFull = !!lotInfo?.capacity && lot !== "lot1" && lotCars >= lotInfo.capacity && !(record && recordLot(record) === lot && liveStatus(record, Date.now()) === "parked");
  const misfit = !lotFits(lot, f.vehicle_type);

  async function save(forceNext = false) {
    setBusy(true);
    setError(null);
    setFullRetry(false);

    const chosen: LotId | null = forceNext ? nextLot : lot;
    const payload = {
      guest_name: f.guest_name.trim() || UNREGISTERED_NAME,
      // now registered; if the dates entered are already over, it stays counted as overstayed
      ...(isUnregistered && f.guest_name.trim() ? { flag: new Date(checkout).getTime() > Date.now() ? null : ("overstayed" as const) } : {}),
      confirmation_number: f.confirmation_number.trim() || null,
      // only sent when used, so saving still works before update 17 is run
      ...(f.booking_site.trim() || record?.booking_site ? { booking_site: f.booking_site.trim() || null } : {}),
      phone: f.phone.trim() || null,
      room_number: f.room_number.trim() || null,
      source: f.source,
      license_plate: f.license_plate.trim(),
      plate_state: f.plate_state.trim() || null,
      make: f.make.trim() || null,
      model: f.model.trim() || null,
      color: f.color.trim() || null,
      lot: chosen,
      location: chosen === "lot1" ? "inside" : "outside",
      vehicle_type: f.vehicle_type,
      arrival_at: arrivalIso,
      days,
      notes: f.notes.trim() || null,
      // only sent when used, so saving still works before the payment fields exist (update 14)
      ...(f.amount_paid.trim() !== "" || f.payment_method || record?.amount_paid != null || record?.payment_method
        ? {
            amount_paid: f.amount_paid.trim() === "" ? null : Math.min(99999, Math.max(0, Number(f.amount_paid) || 0)),
            payment_method: f.payment_method,
          }
        : {}),
      spot_x: isFuture ? null : f.spot?.x ?? null,
      spot_y: isFuture ? null : f.spot?.y ?? null,
      spot_map: isFuture ? null : f.spot?.map ?? null,
      ...(isNew ? { status: isFuture ? "reserved" : "parked" } : {}),
    };

    const sb = supabaseBrowser().from("parking_records");
    // the rate is only sent when it isn't the usual one (or was changed back), so saving still works before update 24 is run
    const withRate = rate !== rateOf(record) ? { ...payload, daily_rate: rate === DAILY_RATE ? null : rate } : payload;
    const send = (p: typeof payload) => (isNew ? sb.insert(p).select().single() : sb.update(p).eq("id", record.id).select().single());
    let { data, error } = await send(withRate);
    const rateLost = noRateColumn(error);
    if (rateLost) ({ data, error } = await send(payload));

    setBusy(false);
    if (error) {
      if (isLotFullError(error.message)) {
        setError(`Lot 1 just filled up (${LOT_CAPACITY} / ${LOT_CAPACITY}). Park this car in ${lotName(nextLot)} instead?`);
        setFullRetry(true);
      } else {
        setError(saveError(error.message));
      }
      return;
    }
    onSaved(data as ParkingRecord, forceNext ? `Lot 1 was full, so this car was saved in ${lotName(nextLot)}.`
      : rateLost ? `Car saved, but not the ${usd(rate)} rate. Run update 24 in Supabase to save rates.` : undefined);
  }

  function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if ((!f.guest_name.trim() && !isUnregistered) || !f.license_plate.trim()) {
      setError("Guest name and plate number are required.");
      return;
    }
    save(false);
  }

  return (
    <form onSubmit={onSubmit} className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
      <div className="min-w-0 space-y-5">
      {/* Vehicle */}
      <section className="card p-5">
        <SectionTitle title="Vehicle" sub={isNew ? "Type a plate, name or confirmation #. Returning guests and reservations pop up." : "Edit any detail and press Save changes."} />

        {picked && (
          <div className="mt-4 flex animate-rise items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
            <Sparkles className="h-4 w-4 shrink-0 text-emerald-500" />
            <span className="flex-1">Filled in from <b>{picked}</b>&apos;s last visit. Check the details are still right.</span>
            <button type="button" aria-label="Dismiss" className="rounded-md p-1 transition hover:bg-emerald-100" onClick={() => setPicked(null)}>
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className="mt-4 grid gap-4">
          <div role="group" aria-label="Vehicle type" className="grid grid-cols-3 gap-2">
            {VEHICLES.map((v) => (
              <button type="button" key={v.id} onClick={() => chooseVehicle(v.id)} data-active={f.vehicle_type === v.id} aria-pressed={f.vehicle_type === v.id}
                className="choice flex min-h-14 flex-wrap items-center justify-center gap-x-3 gap-y-1 px-2 py-2 font-semibold text-slate-700 data-[active=true]:text-brand-700">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/vehicles/${v.id}.webp`} alt="" className="h-8 w-auto rounded mix-blend-multiply dark-photo" /> {v.label}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-[1fr_96px] gap-3">
            <Field label="License plate" required autoFocus={isNew} value={f.license_plate} onChange={(v) => set("license_plate", v.toUpperCase().replace(/[^A-Z0-9 -]/g, "").slice(0, 12))} mono
              icon={<RectangleHorizontal />} placeholder="ABC 1234" {...lookupProps("license_plate")} />
            <Field label="State" value={f.plate_state} onChange={(v) => set("plate_state", v.toUpperCase().slice(0, 3))} placeholder="AZ" />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Field label="Make" value={f.make} onChange={(v) => set("make", v)} placeholder="Toyota" />
            <Field label="Model" value={f.model} onChange={(v) => set("model", v)} placeholder="Camry" />
            <Field label="Color" value={f.color} onChange={(v) => set("color", v)} placeholder="Gray" />
          </div>
        </div>
      </section>

      {/* Guest */}
      <section className="card p-5">
        <SectionTitle title="Guest" />

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Guest name" required={!isUnregistered} value={f.guest_name} onChange={(v) => set("guest_name", v)}
            icon={<UserRound />} placeholder={isUnregistered ? "Not known yet" : "Full name"} {...lookupProps("guest_name")} />
          <div>
            <span className="label">Booked</span>
            <div className="grid grid-cols-2 gap-2">
              {(["walk_in", "online"] as const).map((s) => (
                <button type="button" key={s} onClick={() => set("source", s)} data-active={f.source === s}
                  className="choice flex h-11 items-center justify-center gap-2 text-sm font-semibold text-slate-600 data-[active=true]:text-brand-700">
                  {s === "walk_in" ? <DoorOpen className="h-4 w-4" /> : <Globe className="h-4 w-4" />}
                  {s === "walk_in" ? "Walk-in" : "Online"}
                </button>
              ))}
            </div>
          </div>
          <div className="contents">
            <SiteInput label="Parking booked on" value={f.booking_site} onChange={(v) => set("booking_site", v.slice(0, 60))}
              sites={bookingSites} placeholder="Rightway Parking" />
            <Field label="Confirmation #" value={f.confirmation_number} onChange={(v) => set("confirmation_number", v)}
              icon={<Hash />} placeholder="Optional" mono {...lookupProps("confirmation_number")} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Phone" value={f.phone} onChange={(v) => set("phone", v)} type="tel" icon={<Phone />} placeholder="Optional" />
            <Field label="Room #" value={f.room_number} onChange={(v) => set("room_number", v)} icon={<BedDouble />} placeholder="Optional" />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="notes">Notes</label>
            <textarea id="notes" className="input min-h-20 resize-y" placeholder="Anything staff should know (optional)"
              value={f.notes} onChange={(e) => set("notes", e.target.value)} />
          </div>
        </div>
      </section>

      {/* When */}
      <section className="card p-5">
        <SectionTitle title="Stay" />

        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <div className="order-1">
            <div className="flex items-baseline justify-between gap-2">
              <label className="label">Check-in</label>
              {isNew && arrivalPicked && (
                <button type="button" className="mb-1.5 text-xs font-semibold text-brand-700 hover:underline"
                  onClick={() => { setArrivalPicked(false); set("arrival", toLocalInput(new Date())); }}>
                  Set to now
                </button>
              )}
            </div>
            <DatePicker ariaLabel="Check-in"
              value={new Date(arrivalIso)}
              onChange={(d) => { setArrivalPicked(true); set("arrival", toLocalInput(d)); }}
              triggerClassName="input flex items-center gap-2 text-left"
              renderTrigger={() => (
                <>
                  <CalendarClock className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="flex-1 truncate font-semibold">
                    {isNew && !arrivalPicked ? <>Now <span className="font-normal text-slate-500">· {fmtDateTime(arrivalIso)}</span></> : fmtDateTime(arrivalIso)}
                  </span>
                  <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
                </>
              )} />
            {isNew && (
              <p className="mt-1.5 text-xs text-slate-500">
                {isFuture ? "Later date: saved as a reservation." : isBackfill ? "Earlier date: backfilling a past check-in." : "Pick an earlier date to backfill."}
              </p>
            )}
          </div>
          {isNew || !onUpdateStay ? (
            <>
          <div className="order-3 sm:order-2">
            <label className="label">Check-out</label>
            <DatePicker mode="date" ariaLabel="Check-out" value={checkout}
              minDate={addDays(arrivalIso, 1)}
              onChange={(d) => set("days", daysBetween(new Date(arrivalIso), d))}
              footer={(d) => {
                const n = daysBetween(new Date(arrivalIso), d);
                return <><b className="text-slate-800">{n} day{n > 1 ? "s" : ""}</b> · leaves at {fmtTime(addDays(arrivalIso, n))}</>;
              }}
              triggerClassName="input flex items-center gap-2 text-left"
              renderTrigger={({ open }) => (
                <>
                  <CalendarCheck className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="flex-1 truncate font-semibold">{fmtDateTime(checkout)}</span>
                  <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
                </>
              )} />
            <p className="mt-1.5 text-xs text-slate-500">{days} x 24 hours. Pick a date or set days below.</p>
          </div>
          <div className="order-2 sm:order-3 sm:col-span-2">
            <label className="label" id="days-label">Days paid</label>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="flex h-11 items-center self-start rounded-lg border border-[#b9c2ce] bg-white" aria-labelledby="days-label">
                <button type="button" aria-label="One day less" disabled={days <= 1} onClick={() => set("days", Math.max(1, days - 1))}
                  className="flex h-full w-10 items-center justify-center rounded-l-xl text-slate-500 transition hover:bg-slate-50 hover:text-slate-900 active:scale-95 disabled:opacity-30">
                  <Minus className="h-4 w-4" />
                </button>
                <input type="number" min={1} max={365} value={f.days} aria-label="Days paid"
                  className="h-full w-12 border-x border-slate-200 text-center text-base font-bold tabular-nums outline-none [appearance:textfield] focus:bg-brand-50 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  onChange={(e) => set("days", e.target.value === "" ? ("" as unknown as number) : Number(e.target.value))} />
                <button type="button" aria-label="One day more" onClick={() => set("days", Math.min(365, days + 1))}
                  className="flex h-full w-10 items-center justify-center rounded-r-xl text-slate-500 transition hover:bg-slate-50 hover:text-slate-900 active:scale-95">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <div className="grid flex-1 grid-cols-4 gap-1.5">
                {[1, 2, 3, 7].map((d) => (
                  <button type="button" key={d} onClick={() => set("days", d)} data-active={days === d}
                    className="choice h-11 px-1 text-center text-sm font-semibold text-slate-600 data-[active=true]:text-brand-700">
                    {d === 7 ? "1 week" : `${d} day${d > 1 ? "s" : ""}`}
                  </button>
                ))}
              </div>
            </div>
          </div>
            </>
          ) : (
            <>
          <div className="order-3 sm:order-2">
            <label className="label">Check-out</label>
            <div className="input-readonly gap-2 font-semibold">
              <CalendarCheck className="h-4 w-4 shrink-0" />
              <span className="flex-1 truncate">{fmtDateTime(checkout)}</span>
              <span className="text-xs font-medium">{days} day{days > 1 ? "s" : ""}</span>
            </div>
          </div>
          <div className="order-2 flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50/60 px-4 py-3 sm:order-3 sm:col-span-2">
            <CalendarRange className="h-5 w-5 shrink-0 text-slate-400" />
            <p className="min-w-0 flex-1 text-sm text-slate-600">
              To <b>extend or shorten</b> the stay, use <b>Update stay</b>. It records payment and a note in the Stay history.
            </p>
            <button type="button" className="btn-primary btn-sm" onClick={onUpdateStay}>
              <CalendarRange /> Update stay
            </button>
          </div>
            </>
          )}
        </div>

        {/* payment for the stay (shows on the receipt) */}
        <div className="mt-4 grid gap-4 sm:grid-cols-[180px_1fr]">
          <div>
            <label className="label" htmlFor="amount-paid">Amount paid <span className="font-normal text-slate-400">(optional)</span></label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400">$</span>
              <input id="amount-paid" inputMode="decimal" className="input pl-7 tabular-nums" placeholder={price.toFixed(2)} value={f.amount_paid}
                onChange={(e) => set("amount_paid", e.target.value.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1").slice(0, 8))} />
            </div>
          </div>
          <div>
            <span className="label">Paid by</span>
            <div className="grid grid-cols-4 gap-1.5">
              {PAYMENT_METHODS.map((m) => (
                <button key={m.id} type="button" data-active={f.payment_method === m.id} aria-pressed={f.payment_method === m.id}
                  onClick={() => set("payment_method", f.payment_method === m.id ? null : m.id)}
                  className="choice flex h-11 items-center justify-center gap-1.5 px-2 text-sm font-semibold text-slate-600 data-[active=true]:text-brand-700 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0">
                  {PAY_ICON[m.id]} {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {isFuture && (
          <div className="mt-5 flex gap-3 rounded-xl border border-violet-100 bg-violet-50/70 px-4 py-3 text-sm text-violet-900">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" />
            <p>
              {isNew ? <>Check-in is on a later date, so this is saved as a <b>reservation</b>. </> : null}It shows under <b>Upcoming reservations</b> and
              does not take a spot. When the guest shows up, press <b>Guest arrived</b>. The paid days start counting from that moment.
            </p>
          </div>
        )}
        {isBackfill && new Date(checkout).getTime() <= Date.now() && (
          <div className="mt-5 flex gap-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
            <p>This stay already ended on <b>{fmtDateTime(checkout)}</b>. It will be saved straight into <b>History</b> and won&apos;t take a spot.</p>
          </div>
        )}
      </section>
      </div>

      {/* Lot, price and the save button */}
      <aside className="space-y-5 lg:sticky lg:top-5">
        <section className="card p-5">
          {!isFuture && <>
          <h2 className="text-[17px] font-bold tracking-tight">Park in</h2>

          {lotFull && (
            <p className="mt-3 rounded-lg bg-red-50 px-3 py-2.5 text-sm font-semibold text-red-700">Lot 1 is full. Cars and SUVs go to {lotName(suggestLot("car", ["lot1", ...full]))}.</p>
          )}
          <div role="group" aria-label="Lot" className="mt-3 grid gap-2">
            {lotsFor(f.vehicle_type).map((id) => {
              const l = lotById(id)!;
              const isFull = id === "lot1" && lotFull;
              const free = l.capacity === null ? null : Math.max(0, l.capacity - (id === "lot1" ? insideCount : lotCounts[id] ?? 0));
              const wrongType = !lotFits(id, f.vehicle_type);
              return (
                <button key={id} type="button" onClick={() => chooseLot(id)} disabled={isFull} data-active={lot === id} aria-pressed={lot === id}
                  className="choice flex min-h-[52px] items-center gap-2.5 px-3 py-2">
                  <LotDot lot={id} />
                  <span className="min-w-0">
                    <span className="block font-semibold leading-tight">{l.name}</span>
                    <span className={`block text-[13px] leading-tight ${wrongType ? "font-semibold text-amber-700" : "text-slate-500"}`}>{l.rule}{lotsFull.includes(id) && <b className="text-red-700"> · Full for guests</b>}</span>
                  </span>
                  <span className={`ml-auto whitespace-nowrap text-[13px] font-bold ${free === 0 ? "text-red-700" : free === null ? "text-slate-500" : free <= l.capacity! * 0.15 ? "text-amber-700" : "text-emerald-700"}`}>
                    {free === 0 ? "Full" : free !== null ? `${free} free` : "No limit"}
                  </span>
                </button>
              );
            })}
          </div>

          {overFull && lotInfo && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              <TriangleAlert className="h-4 w-4 shrink-0" />
              <span><b>{lotInfo.name} is full</b> ({lotCars} of {lotInfo.capacity}). You can still save it here.</span>
            </div>
          )}
          {misfit && lotInfo && (
            <div className="mt-3 flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800">
              <TriangleAlert className="h-4 w-4 shrink-0" />
              <span>{lotInfo.name} is for <b>{lotInfo.allowed.includes("truck") ? "trucks" : "cars & SUVs"}</b>. You can still save it here.</span>
            </div>
          )}
          <hr className="my-4 border-slate-200" />
          </>}
        {/* price of the stay: days x the rate per day */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
          <label htmlFor="rate" className="font-semibold">Rate per day</label>
          <RateInput id="rate" value={f.rate} onChange={(v) => set("rate", v)} />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className={"text-sm font-semibold " + (fullyPaid ? "text-emerald-700" : "text-amber-700")}>
              {fullyPaid ? "Paid in full" : paidNow != null ? "Still to collect" : isNew ? "Amount to collect" : "Price for this stay"}
            </div>
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-2xl font-extrabold tabular-nums text-slate-900">{usd(fullyPaid ? price : paidNow != null ? toCollect : price)}</span>
              <span className="text-sm text-slate-600">
                {days} day{days > 1 ? "s" : ""} × {usd(rate)} = {usd(price)}{paidNow != null && toCollect > 0 ? " · " + usd(paidNow) + " paid" : ""}
              </span>
            </div>
          </div>
          {!fullyPaid && (
            <button type="button" className="btn-secondary btn-sm" onClick={() => set("amount_paid", price.toFixed(2))}>
              <Check /> Paid {usd(price)}
            </button>
          )}
        </div>

          <p className="mt-2 text-sm text-slate-600">{isFuture ? `Reserved for ${fmtDateTime(arrivalIso)}` : `Leaves ${fmtDateTime(checkout)}`}</p>

      {error && (
        <div role="alert" className="mt-4 flex animate-rise flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <CircleAlert className="h-4 w-4 shrink-0" />
          <span className="flex-1">{error}</span>
          {fullRetry && (
            <button type="button" className="btn-primary btn-sm" onClick={() => { chooseLot(nextLot); save(true); }}>
              Save in {lotName(nextLot)}
            </button>
          )}
        </div>
      )}

          {/* on phones the button stays at the bottom of the screen */}
          <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:static lg:mt-4 lg:border-0 lg:bg-transparent lg:p-0">
          <button type="submit" className="btn-primary btn-lg w-full" disabled={busy}>
            {busy ? <LoaderCircle className="animate-spin" /> : isNew ? (isFuture ? <CalendarCheck /> : <LogIn />) : <Check />}
            {busy ? "Saving..." : isNew ? (isFuture ? "Save reservation" : "Check in car") : "Save changes"}
          </button>
          </div>
        </section>
        {!isFuture && (
          <LotMapCard pin={f.spot} onChange={choosePin} lot={lot} others={otherPins.filter((o) => o.id !== record?.id)}
            plate={f.license_plate.trim() || undefined} />
        )}
      </aside>
    </form>
  );
}

/** The lots in the order this vehicle should use them, then the rest. */
const lotsFor = (v: VehicleType | null): LotId[] => {
  const first = lotOrderFor(v);
  return [...first, ...LOTS.map((l) => l.id).filter((id) => !first.includes(id))];
};

/** Whole calendar days from one date to another (at least 1). */
function daysBetween(from: Date, to: Date) {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.max(1, Math.min(365, Math.round((b - a) / 86_400_000)));
}

function Field({ label, value, onChange, type = "text", placeholder, required, autoFocus, mono, icon, onFocus, onBlur, onKeyDown, inputRef, suggest }: {
  label: string; value: string; onChange: (v: string) => void; type?: string;
  placeholder?: string; required?: boolean; autoFocus?: boolean; mono?: boolean; icon?: React.ReactNode;
  onFocus?: () => void; onBlur?: () => void; onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: React.Ref<HTMLInputElement>; suggest?: React.ReactNode;
}) {
  const id = useId();
  return (
    <div className="relative">
      <label className="label" htmlFor={id}>
        {label} {required && <span className="text-red-500">*</span>}
      </label>
      <div className="relative">
        {icon && (
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 [&>svg]:h-4 [&>svg]:w-4">{icon}</span>
        )}
        <input id={id} ref={inputRef} type={type} value={value} placeholder={placeholder} required={required} autoFocus={autoFocus}
          autoComplete="off" onFocus={onFocus} onBlur={onBlur} onKeyDown={onKeyDown} onChange={(e) => onChange(e.target.value)}
          className={`input ${icon ? "pl-9" : ""} ${mono ? "font-semibold uppercase tracking-wide placeholder:font-normal placeholder:normal-case placeholder:tracking-normal" : ""}`} />
      </div>
      {suggest}
    </div>
  );
}
