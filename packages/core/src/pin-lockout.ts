// Brute-force protection for staff PINs.
//
// A 4-digit PIN has 10,000 combinations, so without a limit a script can
// find one in minutes. After FREE_ATTEMPTS wrong tries in a row the staff
// member is locked for BASE_LOCK_MS; each further wrong try doubles the
// lock, up to MAX_LOCK_MS. A correct PIN resets the count.

export const FREE_ATTEMPTS = 5;
export const BASE_LOCK_MS = 5 * 60 * 1000;
export const MAX_LOCK_MS = 60 * 60 * 1000;

// Given the number of consecutive failures *including* the one that just
// happened, returns when the lock ends, or null for no lock.
export function lockUntilAfterFailure(failedAttempts: number, now: Date): Date | null {
  if (failedAttempts < FREE_ATTEMPTS) return null;
  const doublings = failedAttempts - FREE_ATTEMPTS;
  const ms = Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** Math.min(doublings, 20));
  return new Date(now.getTime() + ms);
}

// Minutes left on a lock (rounded up), or 0 if not locked.
export function minutesLocked(lockedUntil: Date | null | undefined, now: Date): number {
  if (!lockedUntil) return 0;
  const ms = lockedUntil.getTime() - now.getTime();
  return ms > 0 ? Math.ceil(ms / 60000) : 0;
}
