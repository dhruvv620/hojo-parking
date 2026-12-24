"use client";

import { createContext, useContext, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Plus, Search, X } from "lucide-react";

/** What is typed in the car search. The Dashboard list filters by it. */
const Ctx = createContext<{ q: string; setQ: (q: string) => void }>({ q: "", setQ: () => {} });
export const useCarSearch = () => useContext(Ctx);

export function CarSearchProvider({ children }: { children: React.ReactNode }) {
  const [q, setQ] = useState("");
  return <Ctx.Provider value={{ q, setQ }}>{children}</Ctx.Provider>;
}

/** Search box (or the page name on the Dashboard) and "Check in a car", on top of every staff page. */
export function TopBar() {
  const { q, setQ } = useCarSearch();
  const path = usePathname();
  const router = useRouter();
  const home = path === "/";
  // the Dashboard has this search above its list, and History has its own over every past stay
  const search = !home && path !== "/history";
  return (
    <div className="mb-5 flex items-center gap-2 print:hidden sm:gap-3">
      {home && <h1 className="text-[26px] font-bold leading-tight tracking-tight">Dashboard</h1>}
      {search && (
        <form role="search" className="relative min-w-0 max-w-[560px] flex-1" onSubmit={(e) => { e.preventDefault(); router.push("/"); }}>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-slate-500" />
          <input className="input !border-slate-200 pl-11 pr-10 hover:!border-slate-300 focus:!border-brand-500" value={q} onChange={(e) => setQ(e.target.value)}
            placeholder="Find a car by plate or name" aria-label="Find a car by plate or name" autoComplete="off" enterKeyHint="search" />
          {q && (
            <button type="button" onClick={() => setQ("")} aria-label="Clear search"
              className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition hover:bg-slate-100 hover:text-slate-900">
              <X className="h-4 w-4" />
            </button>
          )}
        </form>
      )}
      {path !== "/cars/new" && (
        <Link href="/cars/new" className="btn-primary ml-auto shrink-0 !px-3 sm:!px-4" aria-label="Check in a car">
          <Plus className="!h-5 !w-5" /> <span className={search ? "hidden sm:inline" : ""}>Check in a car</span>
        </Link>
      )}
    </div>
  );
}
