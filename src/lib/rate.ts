import { DAILY_RATE } from "./config";

/** Price per day of a stay: its own rate, or the usual one. (Saved with the car from update 24 on.) */
export const rateOf = (r: { daily_rate?: number | string | null } | null | undefined) =>
  r?.daily_rate == null ? DAILY_RATE : Number(r.daily_rate);

/** The rate typed in a box as a number; null when the box is empty. */
export const rateValue = (typed: string) => (/\d/.test(typed) ? Number(typed) : null);

/** Only digits, one point and two decimals, up to 9999.99. */
export const cleanRate = (typed: string) =>
  typed.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1").replace(/^(\d{0,4})\d*/, "$1").replace(/(\.\d\d)\d+/, "$1");

/** True when the database has no rate column yet (update 24 not run). */
export const noRateColumn = (error: { message: string } | null) => !!error && /daily_rate/.test(error.message);
