// Single Device students: how long the registered device must go unused before
// a login on another device may take it over. Same effect as logging out there
// automatically — a student who closed the app without logging out (or whose
// browser lost its device id) is not locked out the next day.
export const DEVICE_IDLE_MINUTES = 30;
const IDLE_MS = DEVICE_IDLE_MINUTES * 60 * 1000;

/** Last time the registered device was used (last request, else its login). */
export function deviceLastActive(user: { device_last_seen?: Date | null; device_bound_at?: Date | null }): Date | null {
  const t = user.device_last_seen || user.device_bound_at;
  return t ? new Date(t) : null;
}

/** True while the registered device is still in use, so another device must wait. */
export function deviceInUse(user: { device_last_seen?: Date | null; device_bound_at?: Date | null }, now = new Date()): boolean {
  const last = deviceLastActive(user);
  return !!last && now.getTime() - last.getTime() < IDLE_MS;
}

/** Minutes (at least 1) until the registered device counts as idle. */
export function minutesUntilFree(user: { device_last_seen?: Date | null; device_bound_at?: Date | null }, now = new Date()): number {
  const last = deviceLastActive(user);
  if (!last) return 0;
  return Math.max(1, Math.ceil((last.getTime() + IDLE_MS - now.getTime()) / 60000));
}
