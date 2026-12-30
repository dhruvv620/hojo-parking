# HoJo Parking Manager

A simple parking lot manager for Howard Johnson. It tracks every car in the fenced lot (59 spots), cars parked outside the fence, and upcoming reservations, and checks cars out automatically when their paid time is up.

## How it works

| Rule | What happens |
|---|---|
| **Lot sizes** | Lot 1 has 59 spots, Lot 2 has 11, Lot 3 has 18. At 59 the app shows **LOT 1 FULL**. Lots 2 and 3 close for guests when full; staff get a warning but can still save. The Hotel Lot has no limit. |
| **Lot full** | New cars are not blocked. They are saved as **Outside the fence**. |
| **Check-out time** | Arrival time + (days paid x 24 hours). Worked out for you. |
| **Auto check-out** | When the paid time ends, the car moves to History and its spot frees up (59 becomes 58). Nobody has to press anything. |
| **Future reservations** | Show in **Upcoming reservations**. They take no spot until staff press **Arrived**, and the paid days start counting then. |
| **Car still there after time is up?** | It shows under **Checked out (last 24 hrs)**. Press **Extend** to put it back. |
| **Editing** | Name, plate, make, model, color, phone, room, dates, days and location can all be changed. |
| **Login** | Only staff with an account can open the app. |

The database also enforces the 59 limit in Lot 1, so two desks can't both take the last spot at the same moment.

---

## One-time setup (about 15 minutes)

### 1. Create the database (Supabase)

1. Go to [supabase.com](https://supabase.com), sign in, and click **New project**. Any name works (e.g. `hojo-parking`). Pick a strong database password and the region closest to the hotel.
2. When it's ready, open **SQL Editor** > **New query**.
3. Copy everything in [`supabase/schema.sql`](supabase/schema.sql), paste it in, and click **Run**. You should see "Success".

### 2. Turn off public sign-ups

So that only people you add can log in:

1. **Authentication** > **Sign In / Providers** (called **Providers** in some versions).
2. Turn **off** "Allow new users to sign up". Keep the **Email** provider turned on.

### 3. Add staff logins

1. **Authentication** > **Users** > **Add user** > **Create new user**.
2. Enter the staff member's email and a password, and tick **Auto Confirm User**.
3. Repeat for each person. To remove someone later, delete them here.

### 4. Get the two keys

Go to **Project Settings** > **API** (or click **Connect** at the top) and copy:
- **Project URL**, e.g. `https://abcdefgh.supabase.co`
- **anon / public key** (sometimes called the **publishable** key)

Never use the `service_role` / secret key in this app.

### 5. Put it online (Vercel)

1. Go to [vercel.com](https://vercel.com) and sign in with GitHub.
2. **Add New** > **Project** > import the `hojo-parking` repo.
3. Open **Environment Variables** and add:
   - `NEXT_PUBLIC_SUPABASE_URL` = your Project URL
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = your anon / publishable key
4. Click **Deploy**. After a minute or two you'll get a link like `hojo-parking.vercel.app`. That's the app.

Open the link, log in with a user from step 3, and you're ready.

---

## Daily use

- **Guest arrives (walk-in or online):** **Check in a car** > start typing the name, plate or confirmation number. If they've been here before, click them in the pop-up and their car details fill in. If they have a reservation waiting, click **Open & check in**. Otherwise fill in the details > pick days > **Check in car**. Tell them to park inside the fence and tick the box.
- **Booking for a later date:** **Check in a car** > pick a later check-in date. On the day, press **Guest arrived** on the dashboard, under **Arriving**.
- **Guest extends (or shortens) their stay:** open the car (or use **⋯** on the dashboard) > **Update stay**. Pick the new check-out date, choose **Paid / Not paid yet / No charge**, add the amount and a note. It all shows in the car's **Stay history**, with who made the change and when. Unpaid changes show an amber badge until someone presses **Mark paid**.
- **Guest leaves early:** open the car (or use the table) > **Check out now**.
- **Space opens up for a car parked outside:** press **Move inside** in the table.
- **Lots:** **Lot 1** (fenced lot on E Melvin St) is for cars & SUVs and is the only lot with a hard limit. **Lot 2** (401 N 41st St) is for trucks. **Lot 3** (along E Melvin St, behind the hotel building) takes any vehicle. **Hotel Lot** is at the hotel (4120 E Van Buren St). When adding a car, pick Car / SUV / Truck and the app suggests the lot (trucks to Lot 2; cars & SUVs to Lot 1, or Lot 3 when Lot 1 is full). Staff can always change it.
- **Directions for guests:** the check-in form and the "You're all set" screen have a **Directions to Lot X** button (Google Maps, or Apple Maps). Each lot's destination is the `nav` value in `src/lib/lots.ts`: either a Google Maps share link of the pinned lot (`{ link: "https://maps.app.goo.gl/..." }`) or an address (`{ address: "..." }`).
- **Marking a lot full for guests:** at the bottom right of the dashboard, **Guest form: mark a lot full** has a small button per lot. Click one (red = Full) and guests who would be sent there are told "Lot X is full. Please check with the front desk where to park." instead of getting directions. Their car shows on the dashboard as **Needs a lot**; use **⋯ → Move to Lot …** to assign one. Staff can still choose a full lot themselves.
- **Guest self check-in:** open **Guest form** in the menu, press **Print sign** and put it at the front desk. Guests scan it with their phone, pick Car / SUV / Truck, see where to park, fill in their details and submit. The car appears on the dashboard straight away (marked **Self check-in**). If the QR code is ever misused, press **Make new code** and print the new sign; the old one stops working.
- **Mark where a car is parked (optional):** on Check in a car or a car's page, use **Spot on the map** on the right: pick the lot tab, then tap where the car is. To change a lot's picture, replace its file in `public/maps/` (same framing) and update its width/height in `src/lib/lots.ts`.
- **Find an old record:** **History** > search by name or plate. **Download CSV** gives a spreadsheet.

Tip: on a tablet or phone, open the link and use "Add to Home Screen" so it opens like an app.

## Devices

Account menu → **Staff** → **Devices** lists every phone and computer that has used the app: browser and system, country and internet address, **At hotel / Outside hotel**, first used, last active. New devices are tagged **New** and announced on the dashboard.

- **Remove device:** that device is signed out within about a minute and blocked (it sees "This device was removed"). **Restore** undoes it. You can't remove the device you're using.
- **This is the hotel network:** press once on a front-desk computer so other devices show "At hotel" or "Outside hotel".
- **Rename** (pencil) a device, e.g. "Front desk PC". The Stay history shows which device made each change.
- If someone clears their browser or uses a private window, they appear as a new device (tagged **New**). To stop a person completely, change the shared password.

## Backup

Open the **Account** menu (bottom left; bottom right on phones) → **Backup**:

- **Google Sheet backup:** follow the 5 steps on that page once. After that, every check-in, edit, extension and check-out is copied to your Google Sheet within seconds (tabs **Cars** and **Stay history**). Deleted cars stay in the sheet with a "Deleted at" time. **Send everything now** rewrites the sheet with a fresh full copy.
- **Download a backup file:** **All cars (.csv)** opens in Excel; **Everything (.json)** includes the full Stay history. Save one on a computer or USB drive about once a month.
- If the sheet is ever unreachable, the app keeps working normally; it just won't copy that change. Press **Send everything now** later to catch up.

## Updates

If you set up the database before an update was released, run the matching file once in the Supabase SQL Editor:

- `supabase/update-2-confirmation-number.sql`: adds the Confirmation # field and faster customer look-up.
- `supabase/update-3-stay-history.sql`: adds **Update stay** and the **Stay history** log (extensions, payments, notes).
- `supabase/update-4-map-pin.sql`: adds the optional **Spot on the map** pin (run update 3 first).
- `supabase/update-5-map-areas.sql`: lets the pin be on any of the three parking areas.
- `supabase/update-6-lots-and-guest-form.sql`: Lot 1 / Lot 2 / Lot 3 / Hotel Lot, vehicle type, and the guest QR check-in form.
- `supabase/update-7-sheet-backup.sql`: automatic backup to a Google Sheet.
- `supabase/update-8-security.sql`: security hardening: only approved staff can see data, tamper-proof Stay history, guest form limits. See [SECURITY.md](SECURITY.md).
- `supabase/update-9-history-paging.sql`: fast History paging and sorting by "Left" (the page works without it, but run it).
- `supabase/update-10-lot-full-switches.sql`: the **Lots open for guests** switches on the dashboard.
- `supabase/update-11-guest-lot-choice.sql`: guests choose between the lots they may use (cars & SUVs: Lot 1 or Lot 3; trucks: Lot 2 or Lot 3).
- `supabase/update-12-hide-spot-count.sql`: the guest page no longer receives Lot 1's spot count.
- `supabase/update-13-devices.sql`: device log and **Remove device** (account menu → Staff → Devices).
- `supabase/update-14-pin-and-payments.sql`: **Manager PIN** for risky actions (set it under account menu → Staff), **Amount paid / Paid by** on each stay (the receipt uses the stay's rate per day times the days), and the **Undo** history entry. Forgot the PIN? Run this in the Supabase SQL Editor, then set a new one:
  `update public.app_settings set value = '' where key = 'manager_pin';`
- `supabase/update-15-guest-hotel-lot.sql`: guests with a car or SUV can choose the **Hotel Lot**. The guest form only shows it when Lot 1 and Lot 3 are both full; staff always see it.
- `supabase/update-16-truck-models.sql`: a pickup or large van (Tacoma, F-150, Ram, Sprinter...) entered as Car or SUV on the guest form is saved as a **Truck** and goes to Lot 2 (or Lot 3). The model list is in `src/lib/truckModels.ts` and in this file; change both together.
- `supabase/update-17-booking-sites.sql`: **Where did you book your parking?** on the guest form (required, with suggestions), phone number required on the guest form, **Parking booked on** for staff, and the **Reports → Booking sources** page. A name a guest types shows up as a suggestion for other guests once 2 different guests have used it (or as soon as staff use it). Spelling mistakes can be merged on the Reports page.
- `supabase/update-18-booking-buttons.sql`: the guest form shows the main booking sites as **buttons** (Rightway Parking, Global Airport Parking, Airport Parking Reservations, Way.com, SpotHero, Front Desk) and the rest under **Somewhere else** with a search. "At the front desk" is renamed **Front Desk** (old cars too). Answers like "Lot 1", "online" or "N/A" are refused. On **Reports**, staff move cars from a wrong name to the right site (or **Unknown**), **Add to list** a new real site, and choose which sites are buttons.
- `supabase/update-19-checkin-date.sql`: the guest form asks for a **check-in** date (today, or yesterday if the guest arrived after midnight) next to the check-out date. Days count from the check-in day. Future check-in days are refused so the form can't be filled in before arriving.
- `supabase/update-20-any-checkin-date.sql`: the check-in date can be **any day** (up to 60 days back or a year ahead). A past day backfills the stay. A future day is saved as a **reservation** (no spot used); when that car arrives and fills in the form again with the same plate, the reservation becomes the parked car.

**Outside the fence** (run `supabase/update-23-outside-spots.sql`, after update 21): 9 extra spots outside Lot 1 and 4 outside Lot 2, counted on their own. The guest form sends cars and SUVs to Lot 1, then Lot 3, then outside the Lot 1 fence, then outside the Lot 2 fence; trucks to Lot 2, then Lot 3, then outside the Lot 2 fence. When all are full it says to ask the front desk. Guests can't pick an outside spot while a normal one is open. Staff can move a car with the "..." menu or on the car's page.

**Rate per day** (run `supabase/update-24-daily-rate.sql`): starts at $5 (`DAILY_RATE` in `src/lib/config.ts`) and can be changed for each car on Check in a car or on its receipt. Amount to collect, extra days and the receipt all use it.

**Dashboard:** each circle shows how many cars are in the lot; the thin inner circle is the spots outside its fence. Click a lot, or "Outside", to see only its cars, or tick any mix of lots above the list. The tabs show cars in the lots, overstayed, not registered, leaving today, arriving, and checked out (with the lot they left from). Click a car to extend, check out or move it. **Spots** shows every spot as a tile. To mark a lot full for guests, open **Guest form**.

**Lot filter and Print:** on the dashboard list and in History, tick one lot or any mix (nothing ticked = all lots), then press **Print**. It prints every car that matches the filters, grouped by lot. No database update needed.

Run `supabase/update-21-flags-and-lot-sizes.sql` for the lot sizes and the two flags:

- **Overstayed** (red): the paid time is over but the car is still in the lot. Press **Overstayed** next to it in "Checked out", or on the car's page. It counts in its lot until someone checks it out, or its stay is extended past now.
- **Not registered** (purple): the car is in the lot but nobody checked it in. It has no leaving time and counts until it is checked out. Open it and fill in the guest name to register it. These cars are left out of Reports.
- If a flagged car is checked in again (by staff or the guest form), the flagged entry closes by itself, so it is never counted twice.

**Reports → Trends and Forecast** need no database update. The maths is in `src/lib/forecast.ts`: this month uses the usual cars per weekday from the last 8 weeks (needs 2 weeks of cars), and the next 3 months follow the growth of the last 6 full months (needs 3 full months). Until then the page says "Not enough history yet".

## Changing the lot size

If a lot ever holds a different number of cars, change it in both (`LOT_SIZES` in the app, `lot_capacity` / `lot_size` in Supabase):
- `supabase/schema.sql` (the `lot_capacity` function; run that part again in the SQL Editor)
- `src/lib/config.ts`

## For developers

```bash
cp .env.example .env.local   # fill in the two values
npm install
npm run dev                  # http://localhost:3000
```

Built with Next.js 15, Tailwind CSS 4 and Supabase (Postgres, Auth, Realtime).
