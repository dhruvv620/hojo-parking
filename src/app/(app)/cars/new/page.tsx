"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { CarForm } from "@/components/CarForm";
import { useParking } from "@/lib/useParking";
import { useToast } from "@/components/Toast";
import { useCarSearch } from "@/components/CarSearch";
import { ArrowLeft } from "lucide-react";
import { pinsOf } from "@/lib/types";
import { lotName, recordLot } from "@/lib/lots";

export default function NewCarPage() {
  const router = useRouter();
  const toast = useToast();
  const { setQ } = useCarSearch();
  const { inside, parked, lotCounts, loading } = useParking();

  return (
    <div className="">
      <Link href="/" className="group inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 transition hover:text-brand-700">
        <ArrowLeft className="h-4 w-4 transition-transform group-hover:-translate-x-0.5" /> Dashboard
      </Link>
      <h1 className="mb-1 mt-3 text-[26px] font-bold leading-tight tracking-tight">Check in a car</h1>
      <p className="mb-6 text-sm text-slate-500">The lot is picked for you. Change it if you need to. A later check-in date saves a reservation.</p>
      {loading ? (
        <div className="space-y-5" aria-busy="true">
          <div className="skeleton h-56 rounded-2xl" />
          <div className="skeleton h-80 rounded-2xl" />
        </div>
      ) : (
        <CarForm insideCount={inside.length} lotCounts={lotCounts} otherPins={pinsOf(parked)}
          onSaved={(r, note) => {
            if (note) toast(note, "warn");
            else if (r.status === "reserved") toast(`Reservation saved for ${r.guest_name}.`);
            else toast(`${r.guest_name} checked in (${lotName(recordLot(r))}).`);
            setQ(""); // show the new car, not an old search
            router.push("/");
          }} />
      )}
    </div>
  );
}
