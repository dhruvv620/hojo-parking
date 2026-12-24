"use client";

import { supabaseBrowser } from "./supabase/client";
import { isLotFullError, saveError, type ParkingRecord, type Payment } from "./types";
import { fullLots, lotName, recordLot, suggestLot, type LotId } from "./lots";
import { DAY } from "./time";

type Result = { ok: true; note?: string } | { ok: false; error: string };

const table = () => supabaseBrowser().from("parking_records");

type Patch = Partial<ParkingRecord> & {
  change_note?: string | null;
  change_payment?: Payment | null;
  change_amount?: number | null;
};

async function update(id: string, patch: Patch): Promise<Result> {
  const { error } = await table().update(patch).eq("id", id);
  return error ? { ok: false, error: saveError(error.message) } : { ok: true };
}

/** Where a car goes when Lot 1 is full: Lot 3, or outside the fence if that is full too. */
async function nextLot(vehicle: ParkingRecord["vehicle_type"]): Promise<LotId> {
  const { data } = await table().select("*").eq("status", "parked").or(`flag.not.is.null,checkout_at.gt.${new Date().toISOString()}`);
  const counts: Partial<Record<LotId, number>> = {};
  for (const r of (data as ParkingRecord[]) ?? []) { const l = recordLot(r); if (l) counts[l] = (counts[l] ?? 0) + 1; }
  return suggestLot(vehicle, ["lot1", ...fullLots(counts)]);
}

/**
 * Save something that may need a Lot 1 spot. If Lot 1 filled up in the
 * meantime, save it in the next lot instead and say so.
 */
async function updateWithFallback(r: ParkingRecord, patch: Patch): Promise<Result> {
  const first = await update(r.id, patch);
  if (first.ok || !isLotFullError(first.error)) return first;
  const lot = await nextLot(r.vehicle_type);
  const second = await update(r.id, { ...patch, ...lotPatch(lot) });
  return second.ok ? { ok: true, note: `Lot 1 is full, so this car was put in ${lotName(lot)}.` } : second;
}

const lotPatch = (lot: LotId) => ({ lot, location: lot === "lot1" ? ("inside" as const) : ("outside" as const) });

/** Reservation guest showed up. Paid days start counting now. */
export function markArrived(r: ParkingRecord, full: LotId[]) {
  return updateWithFallback(r, {
    status: "parked",
    arrival_at: new Date().toISOString(),
    ...lotPatch(suggestLot(r.vehicle_type, full)),
  });
}

export function checkOutNow(r: ParkingRecord) {
  return update(r.id, { status: "checked_out" });
}

/** The car's time is over but it is still in the lot: count it again until someone checks it out. */
export async function flagOverstayed(r: ParkingRecord): Promise<Result> {
  // the same car may have been checked in again since
  const key = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const { data, error } = await table().select("*").eq("status", "parked").neq("id", r.id)
    .or(`flag.not.is.null,checkout_at.gt.${new Date().toISOString()}`);
  if (error) return { ok: false, error: /\bflag\b/.test(error.message) ? "Run update 21 in Supabase first, then refresh this page." : error.message };
  const twin = (data as ParkingRecord[]).find((x) => key(x.license_plate) === key(r.license_plate) && (!x.plate_state || !r.plate_state || x.plate_state === r.plate_state));
  if (twin) return { ok: false, error: `${r.license_plate} is already counted in ${lotName(recordLot(twin))} (${twin.guest_name}).` };
  return update(r.id, { status: "parked", flag: "overstayed", change_note: "Flagged as overstayed: still in the lot" });
}

/** Flagged by mistake: the car goes back to checked out at its planned time. */
export const removeFlag = (r: ParkingRecord) => update(r.id, { flag: null, change_note: "Overstayed flag removed" });

/** Days to add so an overstayed car's new check-out is in the future. */
export const daysToCatchUp = (r: ParkingRecord) => Math.max(1, Math.ceil((Date.now() - new Date(r.checkout_at).getTime()) / DAY));

/** Add days. Works for parked cars and for cars that just auto checked out. */
export function extend(r: ParkingRecord, addDays: number) {
  let days = r.days + addDays;
  // If it auto checked out a while ago, make sure the new time is in the future.
  const arrival = new Date(r.arrival_at).getTime();
  while (arrival + days * DAY <= Date.now()) days += 1;
  return updateWithFallback(r, { status: "parked", days });
}

export async function moveToLot(r: ParkingRecord, lot: LotId): Promise<Result> {
  if (recordLot(r) === lot) return { ok: true };
  const res = await update(r.id, lotPatch(lot));
  if (!res.ok && isLotFullError(res.error)) return { ok: false, error: `${lotName("lot1")} is full.` };
  return res;
}

export function cancelReservation(r: ParkingRecord) {
  return update(r.id, { status: "cancelled" });
}

export function restoreReservation(r: ParkingRecord) {
  return update(r.id, { status: "reserved" });
}

/** Delete a record for good. Needs the manager PIN ("" when no PIN is set). */
export async function deleteRecord(r: ParkingRecord, pin: string): Promise<Result> {
  const { data, error } = await supabaseBrowser().rpc("delete_record", { p_id: r.id, p_pin: pin });
  if (error && /delete_record|schema cache|function/i.test(error.message)) {
    // before update 14: delete directly as before
    const old = await table().delete().eq("id", r.id);
    return old.error ? { ok: false, error: old.error.message } : { ok: true };
  }
  const err = error?.message ?? ((data as { ok: boolean; error?: string })?.ok === false ? (data as { error?: string }).error ?? "Could not delete." : null);
  return err ? { ok: false, error: err } : { ok: true };
}

/**
 * Change how many days a car stays (extend or shorten), and record why in the
 * Stay history: payment status, amount and a note.
 */
export function updateStay(
  r: ParkingRecord,
  change: { days: number; payment: Payment | null; amount: number | null; note: string },
) {
  const reopen = r.status === "checked_out" || (r.status === "parked" && new Date(r.checkout_at).getTime() <= Date.now());
  return updateWithFallback(r, {
    days: change.days,
    ...(reopen ? { status: "parked" as const } : {}),
    change_note: change.note.trim() || null,
    change_payment: change.payment,
    change_amount: change.amount,
  });
}

/**
 * Put a record back the way it was before the last button (the Undo on the
 * toast). Shows up in Stay history with the note "Undo".
 * `voidPayment`: the change being undone logged a payment, so clear it.
 */
export async function undoTo(before: ParkingRecord, opts?: { voidPayment?: boolean }): Promise<Result> {
  if (opts?.voidPayment) {
    // update 14 adds this; before that, the old payment line just stays
    await supabaseBrowser().rpc("void_last_payment", { p_record: before.id });
  }
  const res = await update(before.id, {
    status: before.status,
    arrival_at: before.arrival_at,
    days: before.days,
    lot: before.lot,
    location: before.location,
    ...("flag" in before ? { flag: before.flag ?? null } : {}),
    change_note: "Undo",
  });
  if (!res.ok && isLotFullError(res.error)) return { ok: false, error: `Could not undo: ${lotName("lot1")} is full now.` };
  return res;
}

/** Mark a logged unpaid change as paid. */
export async function markChangePaid(changeId: string): Promise<Result> {
  const { error } = await supabaseBrowser().rpc("mark_change_paid", { p_id: changeId });
  return error ? { ok: false, error: error.message } : { ok: true };
}
