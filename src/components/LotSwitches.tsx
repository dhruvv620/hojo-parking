"use client";

import { LOTS } from "@/lib/lots";
import { useLotsFull } from "@/lib/useLotsFull";
import { useToast } from "./Toast";
import { LotDot } from "./ui/bits";

/** Mark a lot Full for guests, so the guest form sends them to the next lot or the front desk. */
export function LotSwitches() {
  const { full, ready, available, setLotFull } = useLotsFull();
  const toast = useToast();
  if (ready && !available) return null; // update 10 not installed yet
  return (
    <section className="card p-5 print:hidden">
      <h2 className="text-[17px] font-bold tracking-tight">Mark a lot full for guests</h2>
      <p className="mb-3 text-[13px] text-slate-500">Guests are no longer sent there. A lot with every spot taken closes by itself.</p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-1">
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
              className={`flex h-11 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors disabled:opacity-50 ${
                isFull ? "border-red-200 bg-red-50 text-red-700" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`}>
              <LotDot lot={l.id} />
              <span className="truncate">{l.name}</span>
              <span className="ml-auto text-[13px]">{isFull ? "Full" : <span className="hidden sm:inline">Open</span>}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
