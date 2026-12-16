"use client";

import { useCallback, useEffect, useState } from "react";
import { supabaseBrowser } from "./supabase/client";

export type BookingSite = { name: string; approved: boolean; hidden: boolean; uses: number; people: number; main?: boolean; sort?: number | null };

/** Every booking site name staff have seen, most used first (needs update 17). */
export function useBookingSites() {
  const [rows, setRows] = useState<BookingSite[]>([]);
  const [ready, setReady] = useState(false);
  const reload = useCallback(async () => {
    const { data, error } = await supabaseBrowser().rpc("staff_booking_sites");
    if (!error && Array.isArray(data)) setRows(data as BookingSite[]);
    setReady(true);
  }, []);
  useEffect(() => { reload(); }, [reload]);
  return { rows, ready, reload, names: rows.filter((r) => !r.hidden).map((r) => r.name) };
}
