/**
 * Spots truck-size vehicles from the make and model a guest types, so a
 * Tacoma entered as "SUV" still goes to the truck lot.
 *
 * The same two patterns are in supabase/update-16-truck-models.sql
 * (function is_truck_model). Change both together.
 *
 * The text is lower-cased, everything that isn't a letter or digit becomes a
 * space, and it is wrapped in spaces, so " toyota tacoma ", " ford f 150 ".
 */
export const VAN_PATTERN =
  " (sprinter|transit(?! connect)|promaster(?! city)|express|savana|econoline|ford e ?(150|250|350)|nv ?(1500|2500|3500)|cargo van|box truck) ";

export const PICKUP_PATTERN =
  " (tacoma|tundra|hilux|ranger|maverick|f ?(150|250|350|450)|f series|super duty|raptor|lightning|silverado|colorado|avalanche|s ?10|sierra|canyon|sonoma|ram|ram ?(1500|2500|3500)|dakota|frontier|titan|ridgeline|gladiator|santa cruz|cybertruck|r1t|hummer|(chevy|chevrolet|gmc|dodge) (1500|2500|3500)|pickup|pick up|truck) ";

const VAN = new RegExp(VAN_PATTERN);
const PICKUP = new RegExp(PICKUP_PATTERN);

export type TruckKind = "pickup" | "van";

export function truckKind(make: string, model: string): TruckKind | null {
  const text = ` ${`${make} ${model}`.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  if (text.trim() === "") return null;
  if (VAN.test(text)) return "van";
  if (PICKUP.test(text)) return "pickup";
  return null;
}
