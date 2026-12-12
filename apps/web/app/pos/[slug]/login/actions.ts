"use server";

import { db, Prisma, verifyPin } from "@dearpos/db";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_TTL_MS,
  cookieName,
  encodeSession,
  readSession,
} from "@/lib/session";
import { startOfBusinessDay } from "@/lib/business-day";
import { safeNextPath } from "@/lib/auth";
import { lockUntilAfterFailure, minutesLocked, pickLocation } from "@dearpos/core";

export async function signIn(input: {
  slug: string;
  staffId: string;
  pin: string;
  next?: string | null;
  locationId?: string | null;
}) {
  if (!/^\d{3,8}$/.test(input.pin)) {
    return { ok: false, error: "Enter a 4-digit PIN" } as const;
  }

  const business = await db.business.findUnique({
    where: { slug: input.slug },
    include: { locations: { select: { id: true, active: true } } },
  });
  if (!business) return { ok: false, error: "Unknown business" } as const;

  // With more than one open location, the register must say which one it's
  // at, so sales, tax and reports land in the right place.
  const location = pickLocation(business.locations, input.locationId);
  if (!location && business.locations.some((l) => l.active)) {
    return { ok: false, error: "Pick this register's location first" } as const;
  }

  const staff = await db.staff.findFirst({
    where: { id: input.staffId, businessId: business.id, active: true },
  });
  if (!staff) return { ok: false, error: "Staff not found" } as const;

  const now = new Date();
  const waitMinutes = minutesLocked(staff.pinLockedUntil, now);
  if (waitMinutes > 0) {
    return {
      ok: false,
      error: `Too many wrong PINs. Try again in ${waitMinutes} min, or ask a manager to reset it.`,
    } as const;
  }

  if (!verifyPin(input.pin, staff.pinHash)) {
    // Count atomically so parallel guesses can't share one attempt.
    const updated = await db.staff.update({
      where: { id: staff.id },
      data: { failedPinAttempts: { increment: 1 } },
      select: { failedPinAttempts: true },
    });
    const lockUntil = lockUntilAfterFailure(updated.failedPinAttempts, now);
    if (lockUntil) {
      await db.staff.update({
        where: { id: staff.id },
        data: { pinLockedUntil: lockUntil },
      });
      return {
        ok: false,
        error: `Too many wrong PINs. Try again in ${minutesLocked(lockUntil, now)} min, or ask a manager to reset it.`,
      } as const;
    }
    return { ok: false, error: "Wrong PIN" } as const;
  }

  if (staff.failedPinAttempts > 0 || staff.pinLockedUntil) {
    await db.staff.update({
      where: { id: staff.id },
      data: { failedPinAttempts: 0, pinLockedUntil: null },
    });
  }

  // Reuse an open shift from earlier today, or open a new one.
  const dayStart = startOfBusinessDay(new Date(), business.timezone);
  const open = await db.shift.findFirst({
    where: {
      businessId: business.id,
      staffId: staff.id,
      clockOut: null,
      clockIn: { gte: dayStart },
    },
    orderBy: { clockIn: "desc" },
  });
  const shift =
    open ??
    (await db.shift.create({
      data: {
        businessId: business.id,
        staffId: staff.id,
        clockIn: new Date(),
      },
    }));

  const expiresAt = Date.now() + SESSION_TTL_MS;
  const token = encodeSession({
    staffId: staff.id,
    shiftId: shift.id,
    businessId: business.id,
    locationId: location?.id ?? null,
    exp: expiresAt,
  });

  const jar = await cookies();
  jar.set(cookieName(input.slug), token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: new Date(expiresAt),
  });

  redirect(
    (safeNextPath(input.slug, input.next) ?? `/pos/${input.slug}`) as never,
  );
}

// Switch staff: drop the cookie but leave the shift open so the next login
// reuses it.
export async function switchStaff(input: { slug: string }) {
  const jar = await cookies();
  jar.delete(cookieName(input.slug));
  redirect(`/pos/${input.slug}/login` as never);
}

export async function setShiftStartingCash(input: {
  slug: string;
  cents: number;
}) {
  if (!Number.isFinite(input.cents) || input.cents < 0) {
    throw new Error("Starting cash must be a non-negative amount");
  }
  const session = await readSession(input.slug);
  if (!session) throw new Error("Not signed in");

  await db.shift.update({
    where: { id: session.shiftId },
    data: { startingCash: new Prisma.Decimal(input.cents).div(100) },
  });
}

export async function closeShiftAndSignOut(input: {
  slug: string;
  endingCashCents: number;
}) {
  if (!Number.isFinite(input.endingCashCents) || input.endingCashCents < 0) {
    throw new Error("Ending cash must be a non-negative amount");
  }
  const session = await readSession(input.slug);
  if (!session) throw new Error("Not signed in");

  await db.shift.updateMany({
    where: { id: session.shiftId, clockOut: null },
    data: {
      clockOut: new Date(),
      endingCash: new Prisma.Decimal(input.endingCashCents).div(100),
    },
  });

  const jar = await cookies();
  jar.delete(cookieName(input.slug));
  redirect(`/pos/${input.slug}/login` as never);
}
