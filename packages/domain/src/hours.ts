const istFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Convert a UTC Date into minutes since midnight in Asia/Kolkata (0..1439). */
export function getIstMinutesOfDay(nowUtc: Date): number {
  const parts = istFormatter.formatToParts(nowUtc);
  const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0';
  const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '0';
  return Number(hourStr) * 60 + Number(minuteStr);
}

function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  return Number(hStr) * 60 + Number(mStr);
}

/**
 * Evaluate "HH:MM-HH:MM" opening hours in Asia/Kolkata, supporting overnight windows
 * such as "18:00-02:00" where closing time is earlier than or equal to opening time.
 */
export function isWithinOpenHours(openHours: string, nowUtc: Date): boolean {
  const match = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(openHours.trim());
  if (!match || !match[1] || !match[2]) {
    return false;
  }
  const openMins = parseMinutes(match[1]);
  const closeMins = parseMinutes(match[2]);
  const currentMins = getIstMinutesOfDay(nowUtc);

  if (closeMins > openMins) {
    return currentMins >= openMins && currentMins < closeMins;
  }
  return currentMins >= openMins || currentMins < closeMins;
}

/**
 * Determine whether a restaurant can accept orders.
 * `is_open` is always enforced; `open_hours` is additionally enforced when `enforceOpenHours` is true.
 */
export function isRestaurantOpenNow(
  restaurant: { isOpen: boolean; openHours: string },
  enforceOpenHours: boolean,
  nowUtc = new Date(),
): boolean {
  if (!restaurant.isOpen) {
    return false;
  }
  if (!enforceOpenHours) {
    return true;
  }
  return isWithinOpenHours(restaurant.openHours, nowUtc);
}
