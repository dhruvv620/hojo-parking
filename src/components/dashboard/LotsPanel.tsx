"use client";

import Link from "next/link";
import { CarFront, Truck } from "lucide-react";
import { LOTS, fullLots, lotOrderFor, type LotId } from "@/lib/lots";
import { activeFlag, type ParkingRecord } from "@/lib/types";
import { LotChip, LotDot } from "@/components/ui/bits";
import { useLotsFull } from "@/lib/useLotsFull";
import { lotsLabel } from "@/components/LotFilter";

/** Where to send the next car, and how full every lot is. Clicking a lot shows its cars in the list. */
export function LotsPanel({ byLot, counts, picked, onPick }: {
  byLot: Record<LotId | "none", ParkingRecord[]>; counts: Record<LotId, number>; picked: LotId[]; onPick: (id: LotId) => void;
}) {
  const full = fullLots(counts);
  const { full: marked } = useLotsFull();
  const next = (v: "car" | "truck") => lotOrderFor(v).find((l) => !full.includes(l)) ?? null;
  return (
    <section className="card" aria-label="Lots">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-2 border-b border-slate-200 px-4 py-3.5 sm:px-5">
        <h2 className="w-full font-bold sm:w-auto">Send the next one to</h2>
        <NextLot icon={<CarFront />} label="Car or SUV" lot={next("car")} />
        <NextLot icon={<Truck />} label="Truck" lot={next("truck")} />
        {marked.length > 0 && (
          <Link href="/qr" className="text-sm font-semibold text-red-700 hover:underline sm:ml-auto">Marked full for guests: {lotsLabel(marked)}</Link>
        )}
      </div>
      <div className="grid divide-y divide-slate-200 md:grid-cols-3 md:divide-x md:divide-y-0">
        {LOTS.filter((l) => l.capacity !== null && !l.parent).map((l) => {
          const under = LOTS.find((o) => o.parent === l.id) ?? LOTS.find((o) => o.id === "hotel")!;
          return (
            <div key={l.id} className="p-2">
              <LotButton lot={l} cars={byLot[l.id]} on={picked.length === 1 && picked[0] === l.id} onClick={() => onPick(l.id)} />
              <button type="button" onClick={() => onPick(under.id)} aria-pressed={picked.length === 1 && picked[0] === under.id}
                title={under.parent ? `Show the cars outside the ${l.name} fence` : "Show the cars in the Hotel Lot"}
                className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors hover:bg-slate-100 aria-pressed:bg-brand-50 sm:px-3">
                <LotDot lot={under.id} />
                <span>{under.parent ? "Outside the fence" : under.name}</span>
                <b className="ml-auto whitespace-nowrap">{under.capacity ? `${counts[under.id]} of ${under.capacity}` : `${counts[under.id]} parked`}</b>
                {under.capacity ? <Free free={under.capacity - counts[under.id]} size={under.capacity} /> : <span className="text-[13px] text-slate-500">No limit</span>}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function NextLot({ icon, label, lot }: { icon: React.ReactNode; label: string; lot: LotId | null }) {
  return (
    <span className="flex items-center gap-2.5 [&>svg]:h-6 [&>svg]:w-6 [&>svg]:stroke-[1.6] [&>svg]:text-slate-500">
      {icon} <span className="text-slate-600">{label}</span>
      <span className="text-[17px]">{lot ? <LotChip lot={lot} /> : <b className="text-red-700">Every lot is full</b>}</span>
    </span>
  );
}

function LotButton({ lot, cars, on, onClick }: { lot: (typeof LOTS)[number]; cars: ParkingRecord[]; on: boolean; onClick: () => void }) {
  const size = lot.capacity!;
  const over = cars.filter((r) => activeFlag(r) === "overstayed").length;
  const unreg = cars.filter((r) => activeFlag(r) === "unregistered").length;
  const base = Math.max(size, cars.length);
  const parts = [
    { n: cars.length - over - unreg, bg: lot.color },
    { n: over, bg: "var(--color-red-600)" },
    { n: unreg, bg: "var(--color-violet-600)" },
  ];
  return (
    <button type="button" onClick={onClick} aria-pressed={on} title={`Show the cars in ${lot.name}`}
      className="block w-full rounded-lg px-2 pb-3 pt-2 text-left transition-colors hover:bg-slate-100 aria-pressed:bg-brand-50 sm:px-3">
      <span className="flex items-center gap-2"><LotDot lot={lot.id} /> <b>{lot.name}</b> <span className="text-[13px] text-slate-500">{lot.rule}</span></span>
      <span className="mt-0.5 flex items-baseline gap-1.5">
        <span className="text-[38px] font-extrabold leading-tight tracking-tight">{cars.length}</span>
        <span className="text-[17px] text-slate-500">of {size}</span>
        <span className="ml-auto"><Free free={size - cars.length} size={size} /></span>
      </span>
      <span className="mt-2 flex h-2 gap-0.5 overflow-hidden rounded bg-slate-200/70" aria-hidden>
        {parts.filter((x) => x.n > 0).map((x) => <span key={x.bg} className="h-full transition-[width] duration-500" style={{ width: `${(x.n / base) * 100}%`, background: x.bg }} />)}
      </span>
      {over + unreg > 0 && <span className="sr-only">{over} overstayed, {unreg} not registered</span>}
    </button>
  );
}

function Free({ free, size }: { free: number; size: number }) {
  return (
    <span className={`whitespace-nowrap text-sm font-bold ${free <= 0 ? "text-red-700" : free <= size * 0.15 ? "text-amber-700" : "text-emerald-700"}`}>
      {free > 0 ? `${free} free` : free === 0 ? "Full" : `${-free} over`}
    </span>
  );
}
