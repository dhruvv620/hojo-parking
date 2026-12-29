"use client";

import { DAILY_RATE } from "@/lib/config";
import { cleanRate, rateValue } from "@/lib/rate";

/** "Rate per day" box. Starts at the usual rate; left empty, it goes back to it. */
export function RateInput({ id, value, onChange, onDone }: {
  id: string; value: string; onChange: (v: string) => void;
  /** When staff leave the box or put the usual rate back. */ onDone?: (rate: number) => void;
}) {
  const done = (v: number) => { onChange(v.toFixed(2)); onDone?.(v); };
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="relative w-28">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500">$</span>
        <input id={id} inputMode="decimal" autoComplete="off" className="input !pl-7 font-semibold" value={value}
          onFocus={(e) => e.target.select()} onChange={(e) => onChange(cleanRate(e.target.value))} onBlur={() => done(rateValue(value) ?? DAILY_RATE)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />
      </span>
      {rateValue(value) !== DAILY_RATE && <button type="button" className="btn-ghost btn-sm" onClick={() => done(DAILY_RATE)}>Back to ${DAILY_RATE.toFixed(2)}</button>}
    </span>
  );
}
