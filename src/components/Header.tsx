"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { ChartColumn, CircleUserRound, DatabaseBackup, History, LayoutGrid, LogOut, Moon, QrCode, Users } from "lucide-react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { HOTEL_NAME } from "@/lib/config";
import { setThemeChoice } from "@/lib/theme";
import { Menu } from "./ui/Dropdown";
import { useConfirm } from "./ui/Confirm";
import { ThemeSwitch } from "./ThemeSwitch";

const LINKS = [
  { href: "/", label: "Dashboard", icon: LayoutGrid },
  { href: "/history", label: "History", icon: History },
  { href: "/reports", label: "Reports", icon: ChartColumn },
  { href: "/qr", label: "Guest form", icon: QrCode },
];

const isActive = (href: string, path: string) => (href === "/" ? path === "/" : path.startsWith(href));

/** Menu on the left on computers, along the bottom on phones and tablets. */
export function AppNav() {
  const path = usePathname();
  // the check-in and car pages have their own button at the bottom of a phone
  const onForm = path.startsWith("/cars/");
  const side = (on: boolean) => `flex h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] font-semibold transition-colors ${on ? "bg-brand-50 text-brand-600" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"}`;
  const tab = (on: boolean) => `flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-lg text-xs font-semibold ${on ? "text-brand-600" : "text-slate-600"}`;
  return (
    <>
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[216px] flex-col border-r border-slate-200 bg-white px-3 py-4 print:!hidden lg:flex">
        <Link href="/" aria-label={`${HOTEL_NAME} Parking, dashboard`} className="mb-5 ml-2 self-start rounded-lg">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt={HOTEL_NAME} className="logo-pill h-auto w-[124px]" />
        </Link>
        <nav aria-label="Main" className="space-y-0.5">
          {LINKS.map(({ href, label, icon: Icon }) => {
            const on = isActive(href, path);
            return <Link key={href} href={href} aria-current={on ? "page" : undefined} className={side(on)}><Icon className="h-5 w-5" /> {label}</Link>;
          })}
        </nav>
        <div className="mt-auto space-y-0.5">
          <button type="button" className={side(false)} onClick={() => setThemeChoice(document.documentElement.dataset.theme === "dark" ? "light" : "dark")}>
            <Moon className="h-5 w-5" /> Light / dark
          </button>
          <AccountMenu className={side(path === "/staff" || path === "/backup")} />
        </div>
      </aside>

      {!onForm && (
        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-slate-200 bg-white px-1 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1 print:!hidden lg:hidden">
          {LINKS.map(({ href, label, icon: Icon }) => {
            const on = isActive(href, path);
            return <Link key={href} href={href} aria-current={on ? "page" : undefined} className={tab(on)}><Icon className="h-5 w-5" /> {label}</Link>;
          })}
          <AccountMenu className={tab(path === "/staff" || path === "/backup")} />
        </nav>
      )}
    </>
  );
}

function AccountMenu({ className }: { className: string }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    supabaseBrowser().auth.getUser().then(({ data }: { data: { user: { email?: string } | null } }) => setEmail(data.user?.email ?? null));
  }, []);

  async function signOut() {
    if (!(await confirm({ title: "Sign out?", message: "You will need your email and password to sign back in.", confirmText: "Sign out", icon: "checkout" }))) return;
    await supabaseBrowser().auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
    <Menu label="Account" align="start" triggerClassName={className}
      header={
        <div className="mb-1 border-b border-slate-100 px-2.5 pb-2.5 pt-1.5">
          <div className="text-xs text-slate-500">Signed in as</div>
          <div className="max-w-60 truncate text-sm font-semibold text-slate-900">{email ?? "..."}</div>
          <ThemeSwitch />
        </div>
      }
      items={[
        { label: "Staff", icon: <Users />, onSelect: () => router.push("/staff") },
        { label: "Backup", icon: <DatabaseBackup />, onSelect: () => router.push("/backup") },
        { label: "Sign out", icon: <LogOut />, onSelect: signOut, danger: true, divider: true },
      ]}>
      <CircleUserRound className="h-5 w-5" /> Account
    </Menu>
  );
}
