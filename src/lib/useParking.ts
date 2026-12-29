"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabaseBrowser } from "./supabase/client";
import { activeFlag, liveStatus, type ParkingRecord } from "./types";
import { DAY, sameDay } from "./time";
import { LOT_CAPACITY } from "./config";
import { withFlags } from "./flags";
import { POLL_MS, poll } from "./poll";
import { LOTS, recordLot, type LotId } from "./lots";

/** Re-renders every 30 seconds so cars check out on time with nobody touching anything. */
export function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/**
 * Everything the dashboard needs: upcoming reservations, parked cars, and cars
 * that left in the last 24 hours. Updates live when any desk makes a change.
 */
export function useParking() {
  const [records, setRecords] = useState<ParkingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const now = useNow();

  const load = useCallback(async () => {
    const since = new Date(Date.now() - DAY).toISOString();
    const { data, error } = await withFlags((flags) => supabaseBrowser()
      .from("parking_records")
      .select("*")
      .or(
        `${flags ? "and(status.eq.parked,flag.not.is.null)," : ""}status.eq.reserved,and(status.eq.parked,checkout_at.gt.${since}),and(status.eq.checked_out,checked_out_at.gt.${since})`,
      )
      .order("arrival_at", { ascending: true }));
    if (error) setError(error.message);
    else {
      setError(null);
      setRecords(data as ParkingRecord[]);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
    const sb = supabaseBrowser();
    let live = false;
    let dropped = false;
    const channel = sb
      .channel("parking-live")
      .on("postgres_changes", { event: "*", schema: "public", table: "parking_records" }, () => load())
      .subscribe((status: string) => {
        live = status === "SUBSCRIBED";
        if (!live) dropped = true;
        // connected again: catch up on anything missed
        else if (dropped) { dropped = false; load(); }
      });
    // backup refresh: rarely while the live connection works, every minute while it is down
    const stop = poll(load, () => (live ? POLL_MS : 60_000));
    return () => {
      sb.removeChannel(channel);
      stop();
    };
  }, [load]);

  const view = useMemo(() => {
    const parked: ParkingRecord[] = [];
    const upcoming: ParkingRecord[] = [];
    const recentlyLeft: ParkingRecord[] = [];
    for (const r of records) {
      const s = liveStatus(r, now);
      if (s === "parked") parked.push(r);
      else if (s === "upcoming") upcoming.push(r);
      else if (s === "auto_out" || s === "checked_out") recentlyLeft.push(r);
    }
    const inside = parked.filter((r) => r.location === "inside"); // = Lot 1, counts toward the limit
    const outside = parked.filter((r) => r.location === "outside");
    const byLot: Record<LotId | "none", ParkingRecord[]> = { lot1: [], lot1_out: [], lot2: [], lot2_out: [], lot3: [], hotel: [], none: [] };
    for (const r of parked) byLot[recordLot(r) ?? "none"].push(r);
    const lotCounts = Object.fromEntries(LOTS.map((l) => [l.id, byLot[l.id].length])) as Record<LotId, number>;
    const leavingToday = parked
      .filter((r) => !activeFlag(r) && sameDay(r.checkout_at, new Date(now)))
      .sort((a, b) => a.checkout_at.localeCompare(b.checkout_at));
    const overstayed = parked.filter((r) => r.flag === "overstayed").sort((a, b) => a.checkout_at.localeCompare(b.checkout_at));
    const unregistered = parked.filter((r) => r.flag === "unregistered");
    recentlyLeft.sort((a, b) => {
      const la = a.status === "checked_out" ? a.checked_out_at! : a.checkout_at;
      const lb = b.status === "checked_out" ? b.checked_out_at! : b.checkout_at;
      return lb.localeCompare(la);
    });
    return {
      parked,
      inside,
      outside,
      byLot,
      lotCounts,
      upcoming,
      recentlyLeft,
      leavingToday,
      overstayed,
      unregistered,
      available: Math.max(0, LOT_CAPACITY - inside.length),
      isFull: inside.length >= LOT_CAPACITY,
    };
  }, [records, now]);

  return { ...view, records, loading, error, now, reload: load };
}
