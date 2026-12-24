"use client";

import Link from "next/link";
import { CarFront, Truck } from "lucide-react";
import { LOTS, fullLots, lotById, lotOrderFor, type LotId } from "@/lib/lots";
import { LotDot } from "@/components/ui/bits";
import { useLotsFull } from "@/lib/useLotsFull";
import { lotsLabel } from "@/components/LotFilter";

/**
 * How full every lot is, as circles: the number is the cars parked, the thin
 * inner circle is the spots outside the fence. Clicking shows those cars in the list.
 */
export function LotsPanel({ counts, picked, onPick }: { counts: Record<LotId, number>; picked: LotId[]; onPick: (id: LotId) => void }) {
  const full = fullLots(counts);
  const { full: marked } = useLotsFull();
  const next = (v: "car" | "truck") => lotOrderFor(v).find((l) => !full.includes(l)) ?? null;
  const car = next("car"), truck = next("truck");
  const none = !car && !truck ? "Every lot is full." : !car ? "No spots left for cars and SUVs." : !truck ? "No spots left for trucks." : null;

  const row = (id: LotId) => {
    const l = lotById(id)!;
    const free = l.capacity === null ? null : l.capacity - counts[id];
    const alone = !l.parent && !LOTS.some((o) => o.parent === id); // no second line under it: the free spots go there
    return (
      <div key={id}>
        <button type="button" onClick={() => onPick(id)} aria-pressed={picked.includes(id)}
          title={l.parent ? `Show the cars outside the ${lotById(l.parent)!.name} fence` : `Show the cars in ${id === "hotel" ? "the Hotel Lot" : l.name}`}
          className="flex min-h-9 w-full flex-wrap items-center gap-x-2 rounded-lg px-2 py-1 text-left leading-tight transition-colors hover:bg-slate-100 aria-pressed:bg-brand-50">
          <span className={`flex items-center gap-2 whitespace-nowrap ${l.parent ? "" : "font-bold"}`}><LotDot lot={id} /> {l.parent ? "Outside" : l.name}</span>
          <span className={`whitespace-nowrap text-sm font-semibold ${alone ? "ml-auto xl:ml-0 xl:w-full xl:pl-[18px]" : "ml-auto"} ${free === null || free === 0 ? "text-slate-500" : free < 0 ? "text-red-700" : free <= l.capacity! * 0.15 ? "text-amber-700" : "text-emerald-700"}`}>
            {free === null ? "No limit" : free > 0 ? `${free} free` : free === 0 ? "Full" : `${-free} over`}
          </span>
        </button>
        {(car === id || truck === id) && (
          <div className="flex flex-wrap gap-1 px-2 pb-1 pt-0.5">
            {car === id && <NextTag color={l.color} icon={<CarFront />} text="Next car" />}
            {truck === id && <NextTag color={l.color} icon={<Truck />} text="Next truck" />}
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="card overflow-hidden" aria-label="Lots">
      <div className="grid grid-cols-2 gap-px bg-slate-200 xl:grid-cols-[1.2fr_1.2fr_1fr_1fr] min-[1400px]:grid-cols-[1.12fr_1.12fr_1fr_1fr]">
        {LOTS.filter((l) => !l.parent).map((l) => {
          const out = LOTS.find((o) => o.parent === l.id);
          return (
            <div key={l.id} className="flex items-center gap-2 bg-white p-3 max-sm:col-span-2 sm:gap-3 sm:p-4">
              <button type="button" tabIndex={-1} aria-hidden onClick={() => onPick(l.id)} className="relative h-[76px] w-[76px] shrink-0 rounded-full sm:h-[104px] sm:w-[104px] xl:h-20 xl:w-20 min-[1400px]:h-[104px] min-[1400px]:w-[104px]">
                <Circle color={l.color} part={l.capacity === null ? null : counts[l.id] / l.capacity} outside={out ? counts[out.id] / out.capacity! : null} />
                <span className="absolute inset-0 flex flex-col items-center justify-center leading-none [font-variant-numeric:normal]">
                  <b className="text-2xl font-bold leading-none tracking-tight sm:text-[29px] xl:text-2xl min-[1400px]:text-[29px]">{counts[l.id]}</b>
                  <span className="mt-1 text-xs text-slate-500 sm:text-[13px]">{l.capacity === null ? (counts[l.id] === 1 ? "car" : "cars") : `of ${l.capacity}`}</span>
                </span>
              </button>
              <div className="min-w-0 flex-1 space-y-0.5">{row(l.id)}{out && row(out.id)}</div>
            </div>
          );
        })}
      </div>
      {(none || marked.length > 0) && (
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-slate-200 px-4 py-2.5 text-sm font-semibold">
          {none && <span>{none}</span>}
          {marked.length > 0 && <Link href="/qr" className="text-brand-700 hover:underline">Marked full for guests: {lotsLabel(marked)}</Link>}
        </div>
      )}
    </section>
  );
}

function NextTag({ color, icon, text }: { color: string; icon: React.ReactNode; text: string }) {
  return <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[13px] font-semibold text-white [&>svg]:h-4 [&>svg]:w-4" style={{ background: `color-mix(in srgb, ${color} 88%, #000)` }}>{icon} {text}</span>;
}

/** `part` null = no limit (dotted circle). `outside` null = no spots outside the fence. */
function Circle({ color, part, outside }: { color: string; part: number | null; outside: number | null }) {
  const ring = (r: number, width: number, share: number, stroke: string) => {
    const round = 2 * Math.PI * r, f = Math.min(1, share);
    return (
      <>
        <circle cx={50} cy={50} r={r} strokeWidth={width} style={{ stroke: `color-mix(in srgb, ${color} 17%, var(--surface, #fff))` }} />
        {f > 0 && <circle cx={50} cy={50} r={r} strokeWidth={width} strokeLinecap={f < 1 ? "round" : "butt"} className="transition-[stroke-dasharray] duration-500"
          strokeDasharray={f < 1 ? `${Math.max(0.1, round * f - width * 0.4)} ${round}` : undefined} style={{ stroke }} />}
      </>
    );
  };
  return (
    <svg viewBox="0 0 100 100" fill="none" className="h-full w-full -rotate-90">
      {part === null
        ? <circle cx={50} cy={50} r={45.5} strokeWidth={4} strokeLinecap="round" strokeDasharray="0.1 10.11" style={{ stroke: color }} opacity={0.6} />
        : ring(45.5, 7, part, color)}
      {outside !== null && ring(35.5, 5, outside, `color-mix(in srgb, ${color} 55%, var(--surface, #fff))`)}
    </svg>
  );
}
