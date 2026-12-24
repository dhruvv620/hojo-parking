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

  /** "18 free", "Full", "2 over" or "No limit". */
  const status = (id: LotId) => {
    const size = lotById(id)!.capacity;
    if (size === null) return <span className="text-slate-600">No limit</span>;
    const free = size - counts[id];
    return <span className={free === 0 ? "text-slate-600" : free < 0 ? "text-red-700" : free <= size * 0.15 ? "text-amber-700" : "text-emerald-700"}>{free > 0 ? `${free} free` : free === 0 ? "Full" : `${-free} over`}</span>;
  };
  const tags = (id: LotId, alone: boolean) => (car === id || truck === id) && (
    <div className={`flex flex-wrap gap-1 px-2 pb-1 pt-0.5 ${alone ? "xl:px-1" : ""}`}>
      {car === id && <NextTag color={lotById(id)!.color} icon={<CarFront />} text="Next car" />}
      {truck === id && <NextTag color={lotById(id)!.color} icon={<Truck />} text="Next truck" />}
    </div>
  );

  return (
    <section className="card overflow-hidden" aria-label="Lots">
      <div className="grid gap-px bg-slate-200 sm:grid-cols-2 xl:grid-cols-[1.2fr_1.2fr_0.95fr_0.95fr] min-[100rem]:grid-cols-[1.06fr_1.06fr_0.95fr_0.95fr]">
        {LOTS.filter((l) => !l.parent).map((l) => {
          const out = LOTS.find((o) => o.parent === l.id);
          const on = picked.includes(l.id) || (!!out && picked.includes(out.id));
          return (
            <div key={l.id} className={`flex min-w-0 items-center gap-4 px-4 py-3.5 transition-colors sm:p-5 xl:gap-3 xl:px-3 min-[100rem]:gap-[clamp(18px,1.2vw,26px)] min-[100rem]:px-[clamp(20px,1.4vw,30px)] xl:py-[clamp(18px,1.45vw,32px)] ${on ? "bg-brand-50" : "bg-white"}`}>
              <button type="button" tabIndex={-1} aria-hidden onClick={() => onPick(l.id)}
                className="relative h-24 w-24 shrink-0 rounded-full transition-transform hover:scale-[1.03] sm:h-32 sm:w-32 xl:h-[clamp(90px,calc(15.3vw-106px),206px)] xl:w-[clamp(90px,calc(15.3vw-106px),206px)]">
                <Circle color={l.color} part={l.capacity === null ? null : counts[l.id] / l.capacity} outside={out ? counts[out.id] / out.capacity! : null} />
                <span className="absolute inset-0 flex flex-col items-center justify-center leading-none [font-variant-numeric:normal]">
                  <b className="text-[32px] font-extrabold leading-none tracking-tight sm:text-[42px] xl:text-[clamp(32px,calc(4.7vw-22px),74px)]">{counts[l.id]}</b>
                  <span className="mt-1 text-[13px] text-slate-600 sm:text-[15px] xl:text-[clamp(13px,0.95vw,19px)]">{l.capacity === null ? (counts[l.id] === 1 ? "car" : "cars") : `of ${l.capacity}`}</span>
                </span>
              </button>
              <div className={`min-w-0 flex-1 space-y-1 ${out ? "max-w-[230px] max-sm:max-w-none" : ""}`}>
                {[l, ...(out ? [out] : [])].map((x) => (
                  <div key={x.id}>
                    <button type="button" onClick={() => onPick(x.id)} aria-pressed={picked.includes(x.id)}
                      title={x.parent ? `Show the cars outside the ${l.name} fence` : `Show the cars in ${x.id === "hotel" ? "the Hotel Lot" : x.name}`}
                      className={`w-full rounded-lg py-1 text-left leading-tight transition-colors hover:bg-slate-100 ${out ? "flex min-h-[34px] flex-wrap items-center justify-between gap-x-2 px-2" : "block px-2 xl:px-1"}`}>
                      <span className={`flex items-center gap-2 whitespace-nowrap ${x.parent ? "" : "font-bold"}`}><LotDot lot={x.id} /> {x.parent ? "Outside" : x.name}</span>
                      <span className={`whitespace-nowrap text-sm font-semibold ${out ? "" : "block pl-[18px]"}`}>{status(x.id)}</span>
                    </button>
                    {tags(x.id, !out)}
                  </div>
                ))}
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
  return <span className="inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[13px] font-semibold text-white [&>svg]:h-4 [&>svg]:w-4 xl:max-[1500px]:[&>svg]:hidden" style={{ background: `color-mix(in srgb, ${color} 88%, #000)` }}>{icon} {text}</span>;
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
