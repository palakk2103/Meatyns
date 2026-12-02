// Human text for the `storeStatus` object the backend sends
// (backend/app/services/storeStatusService.js -> getSellerStoreStatus).

/** "09:00" -> "9:00 AM", "21:30" -> "9:30 PM". */
export function formatTime12h(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || "").trim());
  if (!m) return "";
  const h = Number(m[1]);
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${m[2]} ${suffix}`;
}

export const formatHours = (hours) =>
  hours?.openTime && hours?.closeTime
    ? `${formatTime12h(hours.openTime)} – ${formatTime12h(hours.closeTime)}`
    : "";

const addDays = (yyyyMmDd, n) => {
  const d = new Date(`${yyyyMmDd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** "today" / "tomorrow" / "Monday" / "Mon, 15 Dec" relative to `today`. */
export function relativeDayLabel(date, today) {
  if (!date) return "";
  if (date === today) return "today";
  if (date === addDays(today, 1)) return "tomorrow";
  const d = new Date(`${date}T00:00:00Z`);
  const inAWeek = date <= addDays(today, 6);
  return inAWeek
    ? d.toLocaleDateString("en-IN", { weekday: "long", timeZone: "UTC" })
    : d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

export function formatNextOpen(status) {
  const next = status?.nextOpen;
  if (!next) return "";
  const day = relativeDayLabel(next.date, status.today);
  const time = formatTime12h(next.time);
  return time ? `Opens ${day} at ${time}` : `Opens ${day}`;
}

/**
 * { isOpen, title, detail, tone } for a banner / badge.
 * tone: "open" | "closed"
 */
export function describeStoreStatus(status) {
  if (!status) return null;
  const hours = formatHours(status.todayHours);
  if (status.isOpen) {
    return {
      isOpen: true,
      tone: "open",
      title: "Store open",
      detail: hours ? `Today ${hours}` : "",
    };
  }
  const next = formatNextOpen(status);
  const byReason = {
    holiday: {
      title: "Store closed today",
      detail: [status.holiday?.reason ? `Holiday: ${status.holiday.reason}` : "Holiday", next].filter(Boolean).join(" · "),
    },
    day_off: { title: "Store closed today", detail: next },
    outside_hours: {
      title: "Store closed now",
      detail: [hours ? `Today ${hours}` : "", next].filter(Boolean).join(" · "),
    },
    admin_closed: { title: "Store temporarily closed", detail: "" },
    offline: { title: "Store closed now", detail: "Not taking orders right now" },
    inactive: { title: "Store unavailable", detail: "" },
  };
  const text = byReason[status.reason] || { title: "Store closed", detail: next };
  return { isOpen: false, tone: "closed", ...text };
}

/** Short label for admin / seller tables. */
export function storeStatusBadge(status) {
  if (!status) return { label: "—", tone: "muted" };
  if (status.isOpen) return { label: "Open", tone: "open" };
  const labels = {
    holiday: "Holiday",
    day_off: "Weekly off",
    outside_hours: "Closed (hours)",
    admin_closed: "Closed by admin",
    offline: "Offline",
    inactive: "Inactive",
  };
  return { label: labels[status.reason] || "Closed", tone: "closed" };
}
