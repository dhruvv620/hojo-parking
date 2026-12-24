"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase/client";
import { CarForm } from "@/components/CarForm";
import { useParking } from "@/lib/useParking";
import { useRun, useToast } from "@/components/Toast";
import { activeFlag, carLabel, liveStatus, overBy, pinsOf, UNREGISTERED_NAME, type LiveStatus, type ParkingRecord } from "@/lib/types";
import { fmtDateTime, fmtDuration } from "@/lib/time";
import { useConfirm } from "@/components/ui/Confirm";
import { usePin } from "@/components/ui/Pin";
import { Menu } from "@/components/ui/Dropdown";
import { Avatar, EmptyState, FlagChip, LotChip, Plate, VehicleIcon } from "@/components/ui/bits";
import { fullLots, recordLot } from "@/lib/lots";
import { StayHistory } from "@/components/StayHistory";
import { UpdateStayDialog } from "@/components/UpdateStayDialog";
import { ArrowLeft, CalendarRange, CalendarX2, CircleHelp, Clock, Ellipsis, Flag, FlagOff, Globe, LogIn, LogOut, Receipt, SearchX, Trash2, Undo2 } from "lucide-react";
import { cancelReservation, checkOutNow, daysToCatchUp, deleteRecord, flagOverstayed, markArrived, removeFlag, restoreReservation, undoTo } from "@/lib/actions";

const STATUS: Record<LiveStatus, { text: string; cls: string; dot: string }> = {
  upcoming: { text: "Upcoming reservation", cls: "bg-violet-50 text-violet-700", dot: "bg-violet-500" },
  parked: { text: "Parked", cls: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500" },
  auto_out: { text: "Checked out (auto)", cls: "bg-slate-100 text-slate-700", dot: "bg-slate-400" },
  checked_out: { text: "Checked out (manual)", cls: "bg-slate-100 text-slate-700", dot: "bg-slate-400" },
  cancelled: { text: "Cancelled", cls: "bg-red-50 text-red-700", dot: "bg-red-500" },
};

function BackLink() {
  return (
    <Link href="/" className="group inline-flex items-center gap-1.5 rounded-lg text-sm font-semibold text-slate-500 transition hover:text-brand-700">
      <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" /> Dashboard
    </Link>
  );
}

export default function EditCarPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const toast = useToast();
  const run = useRun();
  const confirm = useConfirm();
  const askPin = usePin();
  const lot = useParking();
  const [record, setRecord] = useState<ParkingRecord | null>(null);
  const [missing, setMissing] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [stayDialog, setStayDialog] = useState<number | null>(null); // days to pre-add, or null when closed
  const [unpaid, setUnpaid] = useState(0);

  const load = useCallback(async () => {
    const { data } = await supabaseBrowser().from("parking_records").select("*").eq("id", id).maybeSingle();
    if (!data) setMissing(true);
    else setRecord(data as ParkingRecord);
    setFormKey((k) => k + 1);
  }, [id]);

  useEffect(() => { load(); }, [load]);

  if (missing) {
    return (
      <div className="card mx-auto mt-10 max-w-md">
        <EmptyState icon={<SearchX />} title="Record not found" text="It may have been deleted."
          action={<Link href="/" className="btn-secondary">Back to dashboard</Link>} />
      </div>
    );
  }
  if (!record || lot.loading)
    return (
      <div className="mx-auto max-w-6xl space-y-5" aria-busy="true">
        <div className="skeleton h-5 w-28" />
        <div className="skeleton h-40 rounded-2xl" />
        <div className="skeleton h-64 rounded-2xl" />
      </div>
    );

  const s = liveStatus(record, lot.now);
  const r = record;
  const flag = activeFlag(record);

  async function checkout() {
    if (await confirm({ title: `Check out ${flag === "unregistered" ? r.license_plate : r.guest_name}?`, message: "The spot frees up right away.", confirmText: "Check out", icon: "checkout" }))
      act(checkOutNow(r), "Checked out. Spot is free.", true);
  }
  async function cancel() {
    if (await confirm({ title: "Cancel this reservation?", message: "You can restore it later if the guest still comes.", confirmText: "Cancel reservation", cancelText: "Keep it", tone: "danger" }))
      act(cancelReservation(r), "Reservation cancelled.", true);
  }
  async function remove() {
    if (!(await confirm({ title: "Delete this record for good?", message: <>{r.guest_name}&apos;s record will be removed from History too. This cannot be undone.</>, confirmText: "Delete", tone: "danger" }))) return;
    const pin = await askPin(`Delete ${r.guest_name}'s record`);
    if (pin === null) return;
    const res = await deleteRecord(r, pin);
    if (res.ok) { toast("Record deleted."); router.push("/"); }
    else toast(res.error, "error");
  }
  /** Runs a button's action; with `undoable`, the toast gets a 10-second Undo. */
  const act = async (p: ReturnType<typeof checkOutNow>, msg: string, undoable = false) => {
    const before = r;
    if (await run(p, msg, undoable ? { undo: () => undoTo(before), after: load } : undefined)) load();
  };

  return (
    <div className="mx-auto max-w-6xl">
      <BackLink />

      {/* Header card */}
      <div className="card mt-3 overflow-hidden">
        <div className="flex items-start gap-3 p-4 sm:items-center sm:gap-4 sm:p-6">
          <span className="hidden sm:block"><Avatar name={record.guest_name} size="lg" tone={flag ? (flag === "overstayed" ? "red" : "violet") : s === "upcoming" ? "violet" : s === "parked" ? "brand" : "slate"} /></span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="min-w-0 break-words text-2xl font-bold leading-tight tracking-tight">{record.guest_name}</h1>
              <span className={`chip ${STATUS[s].cls}`}>
                <span className={`h-1.5 w-1.5 rounded-full ${STATUS[s].dot}`} /> {STATUS[s].text}
              </span>
              {record.guest_name !== UNREGISTERED_NAME || flag !== "unregistered" ? <FlagChip flag={record.flag} /> : null}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
              <Plate plate={record.license_plate} state={record.plate_state} />
              <span className="flex items-center gap-1">
                {record.vehicle_type && <VehicleIcon type={record.vehicle_type} className="h-4 w-4 shrink-0 text-slate-400" />}
                {carLabel(record)}
              </span>
              {record.status !== "reserved" && <LotChip lot={recordLot(record)} />}
              {record.source === "guest_form" && <span className="chip bg-slate-100 text-slate-600">Self check-in</span>}
              {record.booking_site && <span className="chip bg-slate-100 text-slate-600" title="Where the parking was booked"><Globe className="h-3 w-3" /> {record.booking_site}</span>}
              {record.confirmation_number && <span className="font-mono text-xs">#{record.confirmation_number}</span>}
              {unpaid > 0 && (
                <span className="chip bg-amber-100 text-amber-800 ring-1 ring-inset ring-amber-200">
                  <Clock className="h-3 w-3" /> {unpaid} unpaid change{unpaid > 1 ? "s" : ""}
                </span>
              )}
            </div>
          </div>
          <Link href={`/cars/${record.id}/receipt`} className="btn-secondary shrink-0 max-sm:!w-11 max-sm:!px-0" title="Receipt"><Receipt /> <span className="max-sm:sr-only">Receipt</span></Link>
          <Menu label="More" triggerClassName="btn-secondary btn-icon shrink-0" items={[
            { label: "Remove overstayed flag", icon: <FlagOff />, hidden: flag !== "overstayed", onSelect: () => act(removeFlag(r), "Flag removed. The car no longer counts.", true) },
            { label: "Delete record", icon: <Trash2 />, danger: true, onSelect: remove },
          ]}>
            <Ellipsis />
          </Menu>
        </div>

        {/* Quick actions */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 bg-slate-50/60 px-4 py-3.5 max-sm:[&>button]:flex-1 max-sm:[&>span]:mb-1 max-sm:[&>span]:w-full sm:px-6">
          {s === "upcoming" && (
            <>
              <span className="mr-auto text-sm text-slate-600">Expected {fmtDateTime(record.arrival_at)}</span>
              <button className="btn-secondary" onClick={cancel}><CalendarX2 /> Cancel reservation</button>
              <button className="btn-secondary" onClick={() => setStayDialog(0)}><CalendarRange /> Update stay</button>
              <button className="btn-primary" onClick={() => act(markArrived(record, fullLots(lot.lotCounts)), "Checked in. Paid days start now.", true)}>
                <LogIn /> Guest arrived
              </button>
            </>
          )}
          {flag === "overstayed" && (
            <>
              <span className="mr-auto flex items-center gap-1.5 text-sm text-slate-600">
                <Flag className="h-4 w-4 text-red-600" /> Was due {fmtDateTime(record.checkout_at)}
                <b className="text-red-700">· {overBy(record, lot.now)}</b>
              </span>
              <button className="btn-secondary" onClick={checkout}><LogOut /> Check out now</button>
              <button className="btn-primary" onClick={() => setStayDialog(daysToCatchUp(record))}><CalendarRange /> Extend stay</button>
            </>
          )}
          {flag === "unregistered" && (
            <>
              <span className="mr-auto flex items-center gap-1.5 text-sm text-slate-600">
                <CircleHelp className="h-4 w-4 shrink-0 text-violet-600" /> No leaving time. It counts until you check it out. Know the guest? Fill in the name and dates below.
              </span>
              <button className="btn-secondary" onClick={checkout}><LogOut /> Check out now</button>
            </>
          )}
          {s === "parked" && !flag && (
            <>
              <span className="mr-auto flex items-center gap-1.5 text-sm text-slate-600">
                <Clock className="h-4 w-4 text-slate-400" /> Leaves {fmtDateTime(record.checkout_at)}
                <span className="text-slate-400">· in {fmtDuration(new Date(record.checkout_at).getTime() - lot.now)}</span>
              </span>
              <button className="btn-secondary" onClick={checkout}><LogOut /> Check out now</button>
              <button className="btn-primary" onClick={() => setStayDialog(0)}><CalendarRange /> Update stay</button>
            </>
          )}
          {(s === "auto_out" || s === "checked_out") && (
            <>
              <span className="mr-auto text-sm text-slate-600">
                Left {fmtDateTime(s === "auto_out" ? record.checkout_at : record.checked_out_at)}. Car still here?
              </span>
              <button className="btn-secondary !text-red-700" onClick={() => act(flagOverstayed(r), "Flagged as overstayed. It counts again.", true)}>
                <Flag /> Still here, overstayed
              </button>
              <button className="btn-primary" onClick={() => setStayDialog(1)}>
                <Undo2 /> Extend stay
              </button>
            </>
          )}
          {s === "cancelled" && (
            <>
              <span className="mr-auto text-sm text-slate-600">This reservation was cancelled.</span>
              <button className="btn-secondary" onClick={() => act(restoreReservation(record), "Reservation restored.")}>
                <Undo2 /> Restore reservation
              </button>
            </>
          )}
        </div>
      </div>

      <div className="mt-5 space-y-5">
      <StayHistory recordId={record.id} refreshKey={formKey} onUnpaidCount={setUnpaid} />

      <CarForm key={formKey} record={record} insideCount={lot.inside.length} lotCounts={lot.lotCounts} otherPins={pinsOf(lot.parked)}
        onUpdateStay={flag === "unregistered" ? undefined : () => setStayDialog(flag ? daysToCatchUp(record) : 0)}
        onSaved={(r, note) => {
          toast(note ?? "Changes saved.", note ? "warn" : "ok");
          setRecord(r);
          setFormKey((k) => k + 1);
        }} />
      </div>

      <UpdateStayDialog record={stayDialog === null ? null : record} presetAdd={stayDialog ?? 0}
        onClose={() => setStayDialog(null)} onSaved={load} />

      <p className="mt-6 text-center text-xs text-slate-400">
        Added {fmtDateTime(record.created_at)} · Last changed {fmtDateTime(record.updated_at)}
      </p>
    </div>
  );
}
