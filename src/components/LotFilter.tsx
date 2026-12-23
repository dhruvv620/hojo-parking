"use client";

import { Check } from "lucide-react";
import { LOTS, type LotId } from "@/lib/lots";

/**
 * Check-mark buttons for the lots: tick one, or any mix (Lot 1 + Lot 3).
 * Nothing ticked = every lot.
 */
export function LotFilter({ value, onChange, counts, total }: {
  value: LotId[]; onChange: (v: LotId[]) => void; counts?: Record<LotId, number>; total?: number;
}) {
  const toggle = (id: LotId) => {
    const next = LOTS.map((l) => l.id).filter((x) => (x === id ? !value.includes(x) : value.includes(x)));
    onChange(next.length === LOTS.length ? [] : next);
  };
  const cls = (on: boolean) => `flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 text-sm font-semibold transition active:scale-95 ${
    on ? "border-brand-300 bg-brand-50 text-brand-800" : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"}`;
  const count = (n: number | undefined) => n !== undefined && <span className="text-xs tabular-nums opacity-70">{n}</span>;
  return (
    <div role="group" aria-label="Show lots" className="flex flex-wrap gap-1.5">
      <button type="button" aria-pressed={value.length === 0} onClick={() => onChange([])} className={cls(value.length === 0)}>
        All lots {count(total)}
      </button>
      {LOTS.map((l) => {
        const on = value.includes(l.id);
        return (
          <button key={l.id} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(l.id)} className={cls(on)}>
            <span className={`flex h-4 w-4 items-center justify-center rounded border ${on ? "border-brand-600 bg-brand-600 text-white" : "border-slate-300 bg-white"}`}>
              {on && <Check className="h-3 w-3" strokeWidth={3.5} />}
            </span>
            {l.id === "hotel" ? "Hotel" : l.name} {count(counts?.[l.id])}
          </button>
        );
      })}
    </div>
  );
}

/** "Lot 1 and Lot 3", or "All lots" when nothing is ticked. */
export function lotsLabel(v: LotId[]) {
  const names = LOTS.filter((l) => v.includes(l.id)).map((l) => l.name);
  if (!names.length) return "All lots";
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
