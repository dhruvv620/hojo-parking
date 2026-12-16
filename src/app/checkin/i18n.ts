/**
 * Words for the guest check-in form, in English and Spanish.
 * The Spanish should be checked by a Spanish speaker before going live.
 * To change a sentence, change it here in both languages.
 */
import type { LotId, VehicleType } from "@/lib/lots";
import type { TruckKind } from "@/lib/truckModels";

export type Lang = "en" | "es";
export const LANG_KEY = "hojo-guest-lang";

const en = {
  checkIn: "Parking\ncheck-in",
  linkBroken: "This link isn't working",
  linkBrokenText: "Please scan the QR code at the front desk again, or ask the front desk to check you in.",
  allSet: (name: string) => `You're all set, ${name}!`,
  reservedTitle: (name: string) => `Your parking is reserved, ${name}!`,
  reservedNote: (day: string) => `Check-in: ${day}. When you arrive, scan the QR code and fill in this form again with the same plate.`,
  registered: (plate: string): [string, string, string] => ["Your car ", plate, " is registered."],
  parkIn: "Please park in",
  checkout: "Checkout",
  reference: "Reference",
  matched: "We found your online booking and linked it.",
  already: "This car was already checked in, so nothing new was added.",
  showDesk: "Show this screen to the front desk if they ask.",
  another: "Register another car",
  whatParking: "What are you parking?",
  chooseOne: "Please choose one.",
  chooseWhere: "Choose where to park",
  parkHere: "Park here",
  chooseLot: "Choose a lot",
  fromAbove: (lot: string) => `${lot} from above`,
  rules: "Parking rules",
  full: "Full",
  yourDetails: "Your details",
  fullName: "Full name",
  enterName: "Please enter your name.",
  phone: "Phone number",
  enterPhone: "Please enter your phone number so we can reach you about your car.",
  phoneHint: "Only used if we need to reach you about your car.",
  parkingBooking: "Booking website",
  whereBooked: "Which website did you book your parking on?",
  siteHint: "Check your parking confirmation email. The company name is at the top.",
  sitePlaceholder: "e.g. Way.com",
  enterSite: "Please tell us where you booked your parking.",
  siteWords: { mostUsed: "Most used", use: (t: string) => `Use "${t}"` },
  somewhereElse: "Other website",
  change: "change",
  searchSites: "Type the website name",
  siteJunk: "Please pick where you booked, or type the name of the website or company (for example Rightway Parking).",
  frontDesk: "Front Desk",
  optional: "Optional",
  yourCar: "Your car",
  plate: "License plate",
  enterPlate: "Please enter your plate.",
  state: "State",
  make: "Make",
  model: "Model",
  color: "Color",
  required: "Required",
  yourStay: "Check-in and check-out",
  checkinDate: "Check-in",
  today: "Today",
  checkoutDate: "Check-out",
  days: (n: number) => `${n} day${n === 1 ? "" : "s"}`,
  ofParking: "of parking",
  confirmation: "Parking confirmation #",
  submitting: "Submitting...",
  submit: "Submit check-in",
  wrong: "Something went wrong. Please ask the front desk.",
  isFull: (lot: string) => `${lot} is full`,
  parkingFull: "Parking is full",
  askDesk: "Please check with the front desk where to park.",
  dontPark: "Please don't park yet. The front desk will tell you which lot to use.",
  directionsTo: (lot: string) => `Directions to ${lot}`,
  appleMaps: "or open in Apple Maps",
  opensGoogle: ["Opens the lot in Google Maps. Tap ", "Directions", " there."] as [string, string, string],
  vehicle: { car: "Car", suv: "SUV", truck: "Truck" } as Record<VehicleType, string>,
  lotName: { lot1: "Lot 1", lot2: "Lot 2", lot3: "Lot 3", hotel: "Hotel Lot" } as Record<LotId, string>,
  lotRule: { lot1: "Cars & SUVs only", lot2: "Trucks only", lot3: "Any vehicle", hotel: "Cars & SUVs only" } as Record<LotId, string>,
  lotPlace: {
    lot1: "Fenced lot on E Melvin St",
    lot2: "401 N 41st St",
    lot3: "Along E Melvin St, behind the hotel building",
    hotel: "At the hotel, 4120 E Van Buren St",
  } as Record<LotId, string>,
  truckTitle: (name: string, kind: TruckKind) => kind === "van" ? `Your ${name} is a large van.` : `Your ${name} is a pickup truck.`,
  truckBody: (newLot: string | null) => newLot
    ? `Trucks and large vans can't park in Lot 1 or the Hotel Lot. We changed your vehicle to Truck and your lot to ${newLot}.`
    : "Trucks and large vans count as Truck. We changed your vehicle to Truck.",
  notTruck: "Not a truck? Ask the front desk.",
  changed: "Changed",
  towTitle: "Park only in your assigned lot.",
  towText: "Vehicles parked in the wrong lot will be towed at the owner's expense.",
  locale: "en-US",
};

const es: typeof en = {
  checkIn: "Registro de\nestacionamiento",
  linkBroken: "Este enlace no funciona",
  linkBrokenText: "Por favor, escanee otra vez el código QR de la recepción, o pida a la recepción que lo registre.",
  allSet: (name: string) => `¡Listo, ${name}!`,
  reservedTitle: (name: string) => `¡Su estacionamiento está reservado, ${name}!`,
  reservedNote: (day: string) => `Entrada: ${day}. Cuando llegue, escanee el código QR y llene este formulario otra vez con la misma placa.`,
  registered: (plate: string) => ["Su vehículo ", plate, " quedó registrado."],
  parkIn: "Por favor, estacione en",
  checkout: "Salida",
  reference: "Referencia",
  matched: "Encontramos su reservación en línea y la vinculamos.",
  already: "Este vehículo ya estaba registrado, así que no se agregó nada nuevo.",
  showDesk: "Muestre esta pantalla a la recepción si se lo piden.",
  another: "Registrar otro vehículo",
  whatParking: "¿Qué va a estacionar?",
  chooseOne: "Por favor, elija uno.",
  chooseWhere: "Elija dónde estacionar",
  parkHere: "Estacione aquí",
  chooseLot: "Elija un estacionamiento",
  fromAbove: (lot: string) => `${lot} visto desde arriba`,
  rules: "Reglas de estacionamiento",
  full: "Lleno",
  yourDetails: "Sus datos",
  fullName: "Nombre completo",
  enterName: "Por favor, escriba su nombre.",
  phone: "Número de teléfono",
  enterPhone: "Por favor, escriba su número de teléfono para poder contactarlo sobre su vehículo.",
  phoneHint: "Solo lo usamos si necesitamos contactarlo sobre su vehículo.",
  parkingBooking: "Sitio web de la reserva",
  whereBooked: "¿En qué sitio web reservó su estacionamiento?",
  siteHint: "Revise su correo de confirmación. El nombre de la empresa está arriba.",
  sitePlaceholder: "p. ej. Way.com",
  enterSite: "Por favor, díganos dónde reservó su estacionamiento.",
  siteWords: { mostUsed: "Más usados", use: (t: string) => `Usar "${t}"` },
  somewhereElse: "Otro sitio web",
  change: "cambiar",
  searchSites: "Escriba el nombre del sitio web",
  siteJunk: "Por favor, elija dónde reservó o escriba el nombre del sitio web o la empresa (por ejemplo Rightway Parking).",
  frontDesk: "Recepción",
  optional: "Opcional",
  yourCar: "Su vehículo",
  plate: "Placa",
  enterPlate: "Por favor, escriba su placa.",
  state: "Estado",
  make: "Marca",
  model: "Modelo",
  color: "Color",
  required: "Obligatorio",
  yourStay: "Entrada y salida",
  checkinDate: "Entrada",
  today: "Hoy",
  checkoutDate: "Salida",
  days: (n: number) => `${n} día${n === 1 ? "" : "s"}`,
  ofParking: "de estacionamiento",
  confirmation: "N.º de confirmación del estacionamiento",
  submitting: "Enviando...",
  submit: "Enviar registro",
  wrong: "Algo salió mal. Por favor, pregunte en la recepción.",
  isFull: (lot: string) => `${lot} está lleno`,
  parkingFull: "El estacionamiento está lleno",
  askDesk: "Por favor, pregunte en la recepción dónde estacionar.",
  dontPark: "Por favor, no estacione todavía. La recepción le dirá qué estacionamiento usar.",
  directionsTo: (lot: string) => `Cómo llegar a ${lot}`,
  appleMaps: "o abrir en Apple Maps",
  opensGoogle: ["Abre el estacionamiento en Google Maps. Ahí toque ", "Cómo llegar", "."],
  vehicle: { car: "Auto", suv: "SUV", truck: "Pickup" },
  lotName: { lot1: "Lote 1", lot2: "Lote 2", lot3: "Lote 3", hotel: "Lote del hotel" },
  lotRule: { lot1: "Solo autos y SUV", lot2: "Solo pickups", lot3: "Cualquier vehículo", hotel: "Solo autos y SUV" },
  lotPlace: {
    lot1: "Lote cercado en E Melvin St",
    lot2: "401 N 41st St",
    lot3: "A lo largo de E Melvin St, detrás del hotel",
    hotel: "En el hotel, 4120 E Van Buren St",
  },
  truckTitle: (name: string, kind: TruckKind) => kind === "van" ? `Su ${name} es una van grande.` : `Su ${name} es una pickup.`,
  truckBody: (newLot: string | null) => newLot
    ? `Las pickups y vans grandes no pueden estacionarse en el Lote 1 ni en el Lote del hotel. Cambiamos su vehículo a Pickup y su lote a ${newLot}.`
    : "Las pickups y vans grandes cuentan como Pickup. Cambiamos su vehículo a Pickup.",
  notTruck: "¿No es una pickup? Pregunte en la recepción.",
  changed: "Cambiado",
  towTitle: "Estaciónese solo en el lote asignado.",
  towText: "Los vehículos estacionados en el lote equivocado serán remolcados por cuenta del dueño.",
  locale: "es-US",
};

export const WORDS = { en, es };
export type Words = typeof en;

/** Error messages from the database, in Spanish. Unknown messages stay in English. */
const ES_ERRORS: Record<string, string> = {
  "Could not submit.": "No se pudo enviar.",
  "One of the fields is too long.": "Uno de los campos es demasiado largo.",
  "Please choose Car, SUV or Truck.": "Por favor, elija Auto, SUV o Pickup.",
  "Please enter the make and model.": "Por favor, escriba la marca y el modelo.",
  "Please enter your full name.": "Por favor, escriba su nombre completo.",
  "Please enter your phone number.": "Por favor, escriba su número de teléfono.",
  "Please tell us where you booked your parking.": "Por favor, díganos dónde reservó su estacionamiento.",
  "Please write the name of the website or company where you booked, for example Rightway Parking.": "Por favor, escriba el nombre del sitio web o la empresa donde reservó, por ejemplo Rightway Parking.",
  "Please enter your license plate (letters and numbers only).": "Por favor, escriba su placa (solo letras y números).",
  "Please pick a check-out date after today (up to 60 days).": "Por favor, elija una fecha de salida después de hoy (hasta 60 días).",
  "Please pick a check-out date after your check-in date (up to 60 days).": "Por favor, elija una fecha de salida después de su fecha de entrada (hasta 60 días).",
  "Please pick a check-in date within 60 days back or one year ahead.": "Por favor, elija una fecha de entrada dentro de los últimos 60 días o hasta un año adelante.",
  "The check-in form is busy. Please wait a few minutes or ask the front desk.": "El formulario está ocupado. Por favor, espere unos minutos o pregunte en la recepción.",
  "This check-in link is no longer valid. Please ask the front desk.": "Este enlace de registro ya no es válido. Por favor, pregunte en la recepción.",
  "Too many tries from this phone. Please wait a few minutes or ask the front desk.": "Demasiados intentos desde este teléfono. Por favor, espere unos minutos o pregunte en la recepción.",
};

export function translateError(message: string, lang: Lang) {
  return lang === "es" ? ES_ERRORS[message] ?? message : message;
}

/** Spanish if the phone is set to Spanish (or the guest picked it before), otherwise English. */
export function startingLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "en" || saved === "es") return saved;
  } catch {
    /* private window */
  }
  return (navigator.languages?.[0] ?? navigator.language ?? "en").toLowerCase().startsWith("es") ? "es" : "en";
}
