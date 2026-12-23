"use client";

import { useEffect, useState } from "react";
import { HOTEL_NAME } from "@/lib/config";
import { LOTS, recordLot } from "@/lib/lots";
import { fmtDateTime } from "@/lib/time";
import { activeFlag, carLabel, leftAt, liveStatus, overBy, type ParkingRecord } from "@/lib/types";
import { Portal } from "./ui/Dropdown";

export type PrintJob = {
  /** here = cars in the lots now, with a box to tick; history = past stays. */
  kind: "here" | "history";
  title: string;
  /** What was picked: lots, dates, search. */
  filters: string[];
  rows: ParkingRecord[];
};

/** Returns print(job) and the sheet to put on the page. Only the sheet is printed. */
export function usePrintList() {
  const [job, setJob] = useState<PrintJob | null>(null);
  useEffect(() => {
    if (!job) return;
    const root = document.documentElement, title = document.title;
    root.classList.add("printing-list");
    document.title = `${job.title} ${new Date().toLocaleDateString("en-CA")}`; // the file name when saved as PDF
    let clear: ReturnType<typeof setTimeout>;
    const done = () => { clear = setTimeout(() => setJob(null), 500); };
    window.addEventListener("afterprint", done);
    const t = setTimeout(() => window.print(), 100);
    return () => {
      clearTimeout(t); clearTimeout(clear);
      window.removeEventListener("afterprint", done);
      root.classList.remove("printing-list");
      document.title = title;
    };
  }, [job]);
  return { print: setJob, sheet: job && <Portal><Sheet job={job} /></Portal> };
}

const STATUS = { upcoming: "Reservation", parked: "Here now", auto_out: "Left (auto)", checked_out: "Checked out", cancelled: "Cancelled" };

function Sheet({ job }: { job: PrintJob }) {
  const now = Date.now(), here = job.kind === "here";
  const widths = here ? [4, 16, 24, 22, 17, 17] : [15, 21, 20, 16, 16, 12]; // percent
  const groups = [...LOTS.map((l) => ({ id: l.id as string | null, name: l.name })), { id: null, name: "Lot not set" }]
    .map((g) => ({ ...g, rows: job.rows.filter((r) => recordLot(r) === g.id) })).filter((g) => g.rows.length > 0);
  return (
    <div className="print-list">
      <h1>{HOTEL_NAME} Parking: {job.title}</h1>
      <p>{job.filters.join(" · ")} · Printed {fmtDateTime(new Date().toISOString())}</p>
      <p><b>{groups.map((g) => `${g.name}: ${g.rows.length}`).join("   ")}   Total: {job.rows.length}</b></p>
      {groups.map((g) => (
        <table key={g.name}>
          <colgroup>{widths.map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}</colgroup>
          <thead>
            <tr><th colSpan={6} className="lot">{g.name} ({g.rows.length})</th></tr>
            <tr>
              {here && <th aria-label="Seen" />}
              <th>Plate</th>
              <th>Car</th>
              <th>Guest</th>
              <th>Checked in</th>
              <th>{here ? "Leaves" : "Left"}</th>
              {!here && <th>Status</th>}
            </tr>
          </thead>
          <tbody>
            {g.rows.map((r) => {
              const flag = activeFlag(r);
              return (
                <tr key={r.id}>
                  {here && <td><span className="box" /></td>}
                  <td><b>{r.license_plate}</b> {r.plate_state}</td>
                  <td>{carLabel(r)}</td>
                  <td>{r.guest_name}{r.phone && <small>{r.phone}</small>}</td>
                  <td>{fmtDateTime(r.arrival_at)}</td>
                  {here
                    ? <td>{flag === "unregistered" ? "No leaving time" : fmtDateTime(r.checkout_at)}{flag === "overstayed" && <small><b>Overstayed, {overBy(r, now)}</b></small>}</td>
                    : <><td>{liveStatus(r, now) === "parked" || !leftAt(r) ? "-" : fmtDateTime(leftAt(r))}</td><td>{STATUS[liveStatus(r, now)]}{flag && <small>{flag === "overstayed" ? "Overstayed" : "Not registered"}</small>}</td></>}
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
    </div>
  );
}
