// Parking spots in each lot. If one ever changes, change it here AND in Supabase
// (lot_capacity and lot_size, in supabase/schema.sql). lot1_out and lot2_out: outside the fence.
export const LOT_SIZES = { lot1: 59, lot1_out: 9, lot2: 11, lot2_out: 4, lot3: 18 } as const;
export const LOT_CAPACITY = LOT_SIZES.lot1;
export const HOTEL_NAME = "Howard Johnson";
export const APP_NAME = "Parking Manager";
// Parking price per day (24 hours), in dollars. Used to show how much to collect.
export const DAILY_RATE = 5;
