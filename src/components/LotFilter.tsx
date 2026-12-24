"use client";

import { Check } from "lucide-react";
import { LOTS, type LotId } from "@/lib/lots";
import { LotDot } from "./ui/bits";

/**
 * Check-mark buttons for the lots: tick one, or any mix (Lot 1 + Lot 3).
 * Nothing ticked = every lot.
 */
export function LotFilter({ value, onChange }: { value: LotId[]; onChange: (v: LotId[]) => void }) {
  const toggle = (id: LotId) => {
    const next = LOTS.map((l) => l.id).filter((x) => (x === id ? !value.includes(x) : value.includes(x)));
    onChange(next.length === LOTS.length ? [] : next);
  };
  return (
    <div role="group" aria-label="Show lots" className="no-scrollbar -mx-4 flex max-w-[calc(100%+2rem)] gap-2 overflow-x-auto px-4 py-0.5 sm:mx-0 sm:max-w-full sm:flex-wrap sm:px-0">
      {LOTS.map((l) => {
        const on = value.includes(l.id);
        return (
          <button key={l.id} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(l.id)}
            className={`flex h-9 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border px-3 text-sm font-semibold transition-colors ${
              on ? "border-brand-600 bg-brand-50 text-brand-700" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"}`}>
            {on ? <Check className="-mx-[3px] h-4 w-4" strokeWidth={3} /> : <LotDot lot={l.id} />}
            {l.name}
          </button>
        );
      })}
      {value.length > 0 && <button type="button" onClick={() => onChange([])} className="h-9 shrink-0 rounded-lg px-2.5 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100">Clear</button>}
    </div>
  );
}

/** "Lot 1 and Lot 3", or "All lots" when nothing is ticked. */
export function lotsLabel(v: LotId[]) {
  const names = LOTS.filter((l) => v.includes(l.id)).map((l) => l.name);
  if (!names.length) return "All lots";
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
