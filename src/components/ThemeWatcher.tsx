"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { THEME_KEY, applyTheme } from "@/lib/theme";

/** Keeps the colors right: Auto switches at 8 PM / 6 AM, and other tabs can change it. */
export function ThemeWatcher() {
  const path = usePathname();
  useEffect(() => { applyTheme(); }, [path]);
  useEffect(() => {
    const t = setInterval(applyTheme, 60_000);
    const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY) applyTheme(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", applyTheme);
    return () => {
      clearInterval(t);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", applyTheme);
    };
  }, []);
  return null;
}
