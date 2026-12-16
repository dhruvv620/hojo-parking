"use client";

import { useState } from "react";
import { Check, Mail, Search } from "lucide-react";
import { SiteInput, siteKey } from "@/components/SiteInput";

type Words = {
  whereBooked: string;
  somewhereElse: string;
  change: string;
  searchSites: string;
  siteHint: string;
  sitePlaceholder: string;
  siteWords: { mostUsed: string; use: (t: string) => string };
  /** How a saved name is shown to the guest (Front Desk is "Recepción" in Spanish). */
  show: (name: string) => string;
};

/**
 * The main booking sites as buttons, two per row, and "Somewhere else"
 * under them, which opens a search over the rest of the sites.
 */
export function SitePicker({ main, more, value, onChange, words: w, error }: {
  main: string[];
  more: string[];
  value: string;
  onChange: (v: string) => void;
  words: Words;
  error?: string;
}) {
  const [searching, setSearching] = useState(false);
  const k = siteKey(value);
  const onMain = !searching && !!k && main.some((m) => siteKey(m) === k);
  const other = searching || (!!k && !onMain);

  return (
    <div>
      <div className="label">{w.whereBooked} <span className="text-red-500">*</span></div>
      <p className="-mt-0.5 mb-2.5 flex items-start gap-1.5 text-xs text-slate-500"><Mail className="mt-px h-3.5 w-3.5 shrink-0" />{w.siteHint}</p>
      <div role="radiogroup" aria-label={w.whereBooked} className="grid grid-cols-2 gap-2">
        {main.map((m) => {
          const on = !searching && siteKey(m) === k;
          return (
            <button key={m} type="button" role="radio" aria-checked={on} data-active={on}
              onClick={() => { setSearching(false); onChange(m); }}
              className={`choice flex min-h-12 items-center justify-center px-2 py-2.5 text-center text-sm font-semibold leading-tight ${on ? "text-brand-700" : "text-slate-700"} ${error && !value ? "!border-red-300" : ""}`}>
              {w.show(m)}
            </button>
          );
        })}
        <button type="button" role="radio" aria-checked={other} data-active={other}
          onClick={() => { if (!searching) { setSearching(true); if (onMain) onChange(""); } }}
          className={`choice col-span-2 flex min-h-12 items-center justify-center gap-1.5 px-3 py-2.5 text-sm font-semibold ${other ? "text-brand-700" : "text-slate-700"} ${error && !value ? "!border-red-300" : ""}`}>
          {other && !searching ? (
            <>
              <Check className="h-4 w-4 shrink-0" />
              <span className="truncate">{w.show(value)}</span>
              <span className="ml-1 font-normal text-brand-600 underline">{w.change}</span>
            </>
          ) : (
            <><Search className="h-4 w-4 shrink-0" />{w.somewhereElse}</>
          )}
        </button>
      </div>
      {searching && (
        <div className="mt-3">
          <SiteInput id="booking-site" label={w.searchSites} value={value} onChange={(v) => onChange(v.slice(0, 60))} sites={more} placeholder={w.sitePlaceholder}
            words={w.siteWords} autoFocus onPick={(n) => { onChange(n); setSearching(false); }} />
        </div>
      )}
      {error && <p role="alert" className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}
