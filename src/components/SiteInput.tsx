"use client";

import { useId, useRef, useState } from "react";
import { Globe, Plus } from "lucide-react";

/** Same rule as site_key() in the database: only letters and digits, lower case. */
export const siteKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

// Same list as is_junk_site() in the database (update 18): answers that are not a booking site.
const JUNK = new Set(["lot", "lots", "lot1", "lot2", "lot3", "lotone", "lottwo", "lotthree", "online", "onlinebooking", "website", "web", "site",
  "internet", "app", "theapp", "hotel", "thehotel", "hotels", "parking", "parkinglot", "airport", "na", "none", "no", "nope", "idk",
  "dontknow", "donotknow", "notsure", "unknown", "nothing", "other", "others", "phone", "call", "calling", "google", "hojo",
  "howardjohnson", "howardjohnsons", "here", "x", "xx", "xxx", "test", "asdf"]);
export const isJunkSite = (s: string) => {
  const k = siteKey(s);
  return k.length < 2 || /^[0-9]+$/.test(k) || JUNK.has(k);
};

type Props = {
  label: string;
  value: string;
  onChange: (v: string) => void;
  /** Names to suggest, most used first. */
  sites: string[];
  placeholder?: string;
  required?: boolean;
  error?: string;
  hint?: string;
  words?: { mostUsed: string; use: (typed: string) => string };
  id?: string;
  /** Called when a name is chosen from the list (not on every key). */
  onPick?: (name: string) => void;
  autoFocus?: boolean;
};

/**
 * "Where did you book your parking?" box. Suggests names used before:
 * typing "rig" offers "Rightway Parking". Tapping the empty box shows the
 * most used ones. Whatever is typed can also be kept as it is.
 */
export function SiteInput({ label, value, onChange, sites, placeholder, required, error, hint, words, id: givenId, onPick, autoFocus }: Props) {
  const autoId = useId();
  const id = givenId ?? autoId;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const w = words ?? { mostUsed: "Most used", use: (t: string) => `Use "${t}"` };

  const typed = value.trim();
  const k = siteKey(typed);
  const exact = sites.some((s) => siteKey(s) === k);
  const matches = typed
    ? sites.filter((s) => s.toLowerCase().includes(typed.toLowerCase()) || (k.length > 1 && siteKey(s).includes(k)))
        // names that start with what was typed come first
        .sort((a, b) => Number(siteKey(b).startsWith(k)) - Number(siteKey(a).startsWith(k)))
        .slice(0, 6)
    : sites.slice(0, 5);
  const items: { name: string; typed?: boolean }[] = [...matches.map((name) => ({ name })), ...(typed && !exact ? [{ name: typed, typed: true }] : [])];
  const show = open && items.length > 0 && !(exact && matches.length === 1 && siteKey(matches[0]) === k);

  function pick(name: string) {
    onChange(name);
    setOpen(false);
    onPick?.(name);
  }

  function keyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!show) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, items.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); pick(items[Math.min(active, items.length - 1)].name); }
    else if (e.key === "Escape") setOpen(false);
  }

  // highlight the typed part inside a suggestion
  function mark(name: string) {
    const i = typed ? name.toLowerCase().indexOf(typed.toLowerCase()) : -1;
    if (i < 0) return name;
    return <>{name.slice(0, i)}<b className="font-bold text-brand-700">{name.slice(i, i + typed.length)}</b>{name.slice(i + typed.length)}</>;
  }

  return (
    <div className="relative">
      <label htmlFor={id} className="label">{label} {required && <span className="text-red-500">*</span>}</label>
      <div className="relative">
        <Globe className={`pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 ${open ? "text-brand-600" : "text-slate-400"}`} />
        <input id={id} ref={inputRef} value={value} placeholder={placeholder} autoComplete="off" role="combobox" autoFocus={autoFocus}
          aria-expanded={show} aria-controls={`${id}-list`} aria-autocomplete="list"
          onChange={(e) => { onChange(e.target.value); setOpen(true); setActive(0); }}
          onFocus={() => { setOpen(true); setActive(0); }}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => { if (e.key === "Enter" && !show && typed && onPick) { e.preventDefault(); onPick(typed); return; } keyDown(e); }}
          className={`input pl-9 ${error ? "!border-red-400" : ""}`} />
      </div>
      {show && (
        <div id={`${id}-list`} role="listbox" className="menu-panel absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden p-0">
          {!typed && <div className="px-3.5 pb-1 pt-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">{w.mostUsed}</div>}
          {items.map((it, i) => (
            <button key={(it.typed ? "+" : "") + it.name} type="button" role="option" aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()} onClick={() => pick(it.name)} onMouseEnter={() => setActive(i)}
              className={`flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-[15px] ${i ? "border-t border-slate-100" : ""} ${i === active ? "bg-brand-50" : ""}`}>
              {it.typed ? <Plus className="h-4 w-4 shrink-0 text-slate-400" /> : <Globe className={`h-4 w-4 shrink-0 ${i === active ? "text-brand-600" : "text-slate-400"}`} />}
              <span className={`truncate ${it.typed ? "text-slate-500" : "text-slate-800"}`}>
                {it.typed ? w.use(it.name) : mark(it.name)}
              </span>
            </button>
          ))}
        </div>
      )}
      {error ? <p className="mt-1.5 text-xs font-medium text-red-600">{error}</p> : hint ? <p className="mt-1.5 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}
