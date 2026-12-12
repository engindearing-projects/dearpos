import { describe, expect, test } from "bun:test";
import { BASE_LOCK_MS, FREE_ATTEMPTS, MAX_LOCK_MS, lockUntilAfterFailure, minutesLocked } from "./pin-lockout";

const now = new Date("2026-12-12T18:00:00Z");

describe("lockUntilAfterFailure", () => {
  test("no lock before the free attempts run out", () => {
    for (let n = 1; n < FREE_ATTEMPTS; n++) expect(lockUntilAfterFailure(n, now)).toBeNull();
  });

  test("locks, then doubles, then caps", () => {
    const lock = (n: number) => lockUntilAfterFailure(n, now)!.getTime() - now.getTime();
    expect(lock(FREE_ATTEMPTS)).toBe(BASE_LOCK_MS);
    expect(lock(FREE_ATTEMPTS + 1)).toBe(BASE_LOCK_MS * 2);
    expect(lock(FREE_ATTEMPTS + 2)).toBe(BASE_LOCK_MS * 4);
    expect(lock(FREE_ATTEMPTS + 50)).toBe(MAX_LOCK_MS);
  });
});

describe("minutesLocked", () => {
  test("rounds up and reads zero once the lock has passed", () => {
    expect(minutesLocked(new Date(now.getTime() + 61_000), now)).toBe(2);
    expect(minutesLocked(new Date(now.getTime() - 1), now)).toBe(0);
    expect(minutesLocked(null, now)).toBe(0);
  });
});
