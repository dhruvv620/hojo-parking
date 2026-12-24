"use client";

import Link from "next/link";
import { CarFront, Truck } from "lucide-react";
import { LOTS, fullLots, lotById, lotOrderFor, type LotId } from "@/lib/lots";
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

  /** "18 free", "Full", "2 over" or "No limit". */
  const status = (id: LotId) => {
    const size = lotById(id)!.capacity;
    if (size === null) return <span className="text-slate-600">No limit</span>;
    const free = size - counts[id];
    return <span className={free === 0 ? "text-slate-600" : free < 0 ? "text-red-700" : free <= size * 0.15 ? "text-amber-700" : "text-emerald-700"}>{free > 0 ? `${free} free` : free === 0 ? "Full" : `${-free} over`}</span>;
  };
  const tags = (id: LotId) => (car === id || truck === id) && (
    <div className="mb-1 mt-1.5 flex flex-wrap gap-1.5">
      {car === id && <NextTag color={lotById(id)!.color} icon={<CarFront />} text="Next car" />}
      {truck === id && <NextTag color={lotById(id)!.color} icon={<Truck />} text="Next truck" />}
    </div>
  );

  return (
    <section className="card overflow-hidden" aria-label="Lots">
      <div className="grid gap-px bg-slate-200 sm:grid-cols-2 xl:grid-cols-[1.02fr_1.02fr_1.02fr_1fr]">
        {LOTS.filter((l) => !l.parent).map((l) => {
          const out = LOTS.find((o) => o.parent === l.id);
          const on = picked.includes(l.id) || (!!out && picked.includes(out.id));
          return (
            <div key={l.id} className={`flex min-w-0 items-center gap-4 px-4 py-3.5 transition-colors sm:p-5 xl:gap-[clamp(12px,1.2vw,26px)] xl:px-[clamp(14px,1.3vw,28px)] xl:py-[clamp(18px,1.45vw,32px)] ${on ? "bg-brand-50" : "bg-white"}`}>
              <button type="button" tabIndex={-1} aria-hidden onClick={() => onPick(l.id)}
                className="relative h-24 w-24 shrink-0 rounded-full transition-transform hover:scale-[1.03] sm:h-32 sm:w-32 xl:h-[clamp(94px,calc(13.75vw-80px),206px)] xl:w-[clamp(94px,calc(13.75vw-80px),206px)]">
                <Circle color={l.color} part={l.capacity === null ? null : counts[l.id] / l.capacity} outside={out ? counts[out.id] / out.capacity! : null} />
                <span className="absolute inset-0 flex flex-col items-center justify-center leading-none [font-variant-numeric:normal]">
                  <b className="text-[32px] font-extrabold leading-none tracking-tight sm:text-[42px] xl:text-[clamp(32px,calc(4.7vw-22px),74px)]">{counts[l.id]}</b>
                  <span className="mt-1 text-[13px] text-slate-600 sm:text-[15px] xl:text-[clamp(13px,0.95vw,19px)]">{l.capacity === null ? (counts[l.id] === 1 ? "car" : "cars") : `of ${l.capacity}`}</span>
                </span>
              </button>
              <div className="min-w-0 leading-tight">
                <button type="button" onClick={() => onPick(l.id)} aria-pressed={picked.includes(l.id)} title={`Show the cars in ${l.id === "hotel" ? "the Hotel Lot" : l.name}`}
                  className="block whitespace-nowrap rounded-md text-left underline-offset-4 hover:underline">
                  <span className="block text-xl font-bold tracking-tight sm:text-2xl xl:text-[clamp(20px,1.5vw,31px)] xl:leading-tight">{l.name}</span>
                  <span className="block text-base font-bold sm:text-lg xl:text-[clamp(16px,1.12vw,23px)] xl:leading-snug">{status(l.id)}</span>
                </button>
                {tags(l.id)}
                {out && (
                  <button type="button" onClick={() => onPick(out.id)} aria-pressed={picked.includes(out.id)} title={`Show the cars outside the ${l.name} fence`}
                    className="mt-1 block whitespace-nowrap rounded-md py-0.5 text-left text-[15px] underline-offset-4 hover:underline sm:text-base xl:text-[clamp(15px,1vw,20px)] xl:leading-snug">
                    Outside <b>{status(out.id)}</b>
                  </button>
                )}
                {out && tags(out.id)}
              </div>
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
  return <span className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-bold text-white xl:h-[clamp(28px,1.95vw,40px)] xl:gap-2 xl:px-[clamp(9px,0.7vw,14px)] xl:text-[clamp(14px,0.88vw,19px)] [&>svg]:h-[1.35em] [&>svg]:w-[1.35em] xl:max-[1500px]:[&>svg]:hidden" style={{ background: `color-mix(in srgb, ${color} 88%, #000)` }}>{icon} {text}</span>;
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
