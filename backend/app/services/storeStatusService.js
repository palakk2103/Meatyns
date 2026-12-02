/**
 * Is a seller's shop open right now, and if not, why and when does it open?
 *
 * Rules, in order:
 * 1. Seller inactive / application not approved          -> closed.
 * 2. Admin closed the outlet (adminClosed)                 -> closed.
 * 3. Today (IST) is one of the seller's holidays           -> closed all day.
 * 4. Seller's manual toggle is active (isManualOverride)   -> seller.isOnline.
 * 5. Weekly store hours enabled (storeHours.enabled)       -> today's schedule.
 * 6. Otherwise                                             -> seller.isOnline (default true).
 *
 * All day/time maths is done in India time (Asia/Kolkata), whatever the
 * server's own time zone is.
 */

export const DAYS_OF_WEEK = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const IST_SHIFT_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** { date: "YYYY-MM-DD", day: "Monday", time: "HH:mm" } in IST. */
export function istParts(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_SHIFT_MS);
  const iso = shifted.toISOString();
  return {
    date: iso.slice(0, 10),
    day: DAYS_OF_WEEK[shifted.getUTCDay()],
    time: iso.slice(11, 16),
  };
}

export const istToday = (date = new Date()) => istParts(date).date;

const holidayOn = (seller, dateStr) =>
  (Array.isArray(seller?.holidays) ? seller.holidays : []).find((h) => h?.date === dateStr) || null;

const scheduleEnabled = (seller) =>
  Boolean(
    seller?.storeHours?.enabled &&
      Array.isArray(seller.storeHours.schedule) &&
      seller.storeHours.schedule.length > 0,
  );

const scheduleFor = (seller, dayName) =>
  scheduleEnabled(seller) ? seller.storeHours.schedule.find((s) => s.day === dayName) || null : null;

const withinHours = (time, open, close) => {
  if (!open || !close) return true;
  const o = String(open).trim();
  const c = String(close).trim();
  // Overnight shift (e.g. 22:00 to 04:00) wraps past midnight.
  return o <= c ? time >= o && time <= c : time >= o || time <= c;
};

/**
 * When does the store next open? Only answerable when the store follows its
 * own calendar (holidays / weekly hours), not when someone switched it off.
 * Returns { date, day, time } (time may be null) or null.
 */
function findNextOpening(seller, now) {
  const today = istParts(now);
  for (let i = 0; i < 14; i += 1) {
    const p = istParts(new Date(now.getTime() + i * DAY_MS));
    if (holidayOn(seller, p.date)) continue;
    if (!scheduleEnabled(seller)) {
      // No weekly hours: closed only because of a holiday, so the next
      // non-holiday day opens (time unknown).
      if (i === 0) continue;
      return { date: p.date, day: p.day, time: null };
    }
    const sched = scheduleFor(seller, p.day);
    if (sched && sched.isOpen === false) continue;
    const openTime = sched?.openTime || null;
    if (i === 0 && (!openTime || today.time >= openTime)) continue;
    return { date: p.date, day: p.day, time: openTime };
  }
  return null;
}

/**
 * Full status for display (customer banner, admin list, seller panel).
 * reason: "open" | "inactive" | "admin_closed" | "holiday" | "offline" |
 *         "day_off" | "outside_hours"
 */
export function getSellerStoreStatus(seller, date = new Date()) {
  const now = istParts(date);
  const todaySched = scheduleFor(seller, now.day);
  const todayHours =
    todaySched && todaySched.isOpen !== false
      ? { openTime: todaySched.openTime || null, closeTime: todaySched.closeTime || null }
      : null;
  const holiday = holidayOn(seller, now.date);
  const base = {
    today: now.date,
    hoursEnabled: scheduleEnabled(seller),
    todayHours,
    holiday: holiday ? { date: holiday.date, reason: holiday.reason || "" } : null,
    nextOpen: null,
  };
  const closed = (reason, withNextOpen = false) => ({
    ...base,
    isOpen: false,
    reason,
    nextOpen: withNextOpen ? findNextOpening(seller, date) : null,
  });

  if (!seller) return { ...closed("inactive"), hoursEnabled: false };
  if (seller.isActive === false) return closed("inactive");
  if (seller.applicationStatus && seller.applicationStatus !== "approved") return closed("inactive");
  if (seller.adminClosed === true) return closed("admin_closed");
  if (holiday) return closed("holiday", true);

  if (seller.isManualOverride) {
    return seller.isOnline ?? true ? { ...base, isOpen: true, reason: "open" } : closed("offline");
  }

  if (scheduleEnabled(seller) && todaySched) {
    if (todaySched.isOpen === false) return closed("day_off", true);
    if (!withinHours(now.time, todaySched.openTime, todaySched.closeTime)) {
      return closed("outside_hours", true);
    }
    return { ...base, isOpen: true, reason: "open" };
  }

  return seller.isOnline ?? true ? { ...base, isOpen: true, reason: "open" } : closed("offline");
}

export function getSellerCurrentOpenStatus(seller, date = new Date()) {
  return getSellerStoreStatus(seller, date).isOpen;
}

/** Fields a Seller query must select for the functions above. */
export const STORE_STATUS_FIELDS =
  "isOnline isManualOverride adminClosed adminClosedReason storeHours holidays isActive applicationStatus";
