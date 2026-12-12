"use server";

import { requirePermission } from "@/lib/auth";
import { db, hashPin } from "@dearpos/db";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

const ROLES = ["owner", "manager", "cashier", "server"] as const;
type Role = (typeof ROLES)[number];

function validatePin(pin: string) {
  if (!/^\d{3,8}$/.test(pin)) {
    throw new Error("PIN must be 3 to 8 digits");
  }
}

// Managers run the floor, but only an owner may create, edit or re-PIN an
// owner, or make someone an owner; otherwise a manager could take over the
// owner's account.
async function assertMayTouchOwner(
  actorRole: string,
  businessId: string,
  staffId: string | null,
  newRole: string | null,
) {
  if (actorRole === "owner") return;
  if (newRole === "owner") {
    throw new Error("Only an owner can give someone the owner role");
  }
  if (staffId) {
    const target = await db.staff.findFirst({
      where: { id: staffId, businessId },
      select: { role: true },
    });
    if (target?.role === "owner") {
      throw new Error("Only an owner can change an owner's details or PIN");
    }
  }
}

function validateRole(role: string): asserts role is Role {
  if (!ROLES.includes(role as Role)) {
    throw new Error(`Role must be one of: ${ROLES.join(", ")}`);
  }
}

export async function createStaff(input: {
  slug: string;
  name: string;
  role: string;
  pin: string;
}) {
  const who = await requirePermission(input.slug, "manageBusiness");
  if (!input.name.trim()) throw new Error("Name is required");
  validateRole(input.role);
  validatePin(input.pin);

  const business = await db.business.findUnique({
    where: { slug: input.slug },
    select: { id: true },
  });
  if (!business) throw new Error("Business not found");

  // Reactivate an existing staff with the same name rather than failing on
  // the (businessId, name) unique constraint.
  const existing = await db.staff.findFirst({
    where: { businessId: business.id, name: input.name.trim() },
  });
  await assertMayTouchOwner(
    who.staff.role,
    business.id,
    existing?.id ?? null,
    input.role,
  );

  if (existing) {
    await db.staff.update({
      where: { id: existing.id },
      data: {
        active: true,
        role: input.role,
        pinHash: hashPin(input.pin),
      },
    });
  } else {
    await db.staff.create({
      data: {
        businessId: business.id,
        name: input.name.trim(),
        role: input.role,
        pinHash: hashPin(input.pin),
      },
    });
  }

  revalidatePath(`/admin/${input.slug}/staff` as never);
  redirect(`/admin/${input.slug}/staff` as never);
}

export async function updateStaff(input: {
  slug: string;
  staffId: string;
  name: string;
  role: string;
}) {
  const who = await requirePermission(input.slug, "manageBusiness");
  if (!input.name.trim()) throw new Error("Name is required");
  validateRole(input.role);

  const business = await db.business.findUnique({
    where: { slug: input.slug },
    select: { id: true },
  });
  if (!business) throw new Error("Business not found");

  await assertMayTouchOwner(who.staff.role, business.id, input.staffId, input.role);

  await db.staff.updateMany({
    where: { id: input.staffId, businessId: business.id },
    data: { name: input.name.trim(), role: input.role },
  });
  revalidatePath(`/admin/${input.slug}/staff` as never);
  redirect(`/admin/${input.slug}/staff` as never);
}

export async function resetStaffPin(input: {
  slug: string;
  staffId: string;
  pin: string;
}) {
  const who = await requirePermission(input.slug, "manageBusiness");
  validatePin(input.pin);
  const business = await db.business.findUnique({
    where: { slug: input.slug },
    select: { id: true },
  });
  if (!business) throw new Error("Business not found");

  await assertMayTouchOwner(who.staff.role, business.id, input.staffId, null);

  // A new PIN also clears any wrong-PIN lock.
  await db.staff.updateMany({
    where: { id: input.staffId, businessId: business.id },
    data: { pinHash: hashPin(input.pin), failedPinAttempts: 0, pinLockedUntil: null },
  });
  revalidatePath(`/admin/${input.slug}/staff` as never);
}

export async function setStaffActive(input: {
  slug: string;
  staffId: string;
  active: boolean;
}) {
  const who = await requirePermission(input.slug, "manageBusiness");
  const business = await db.business.findUnique({
    where: { slug: input.slug },
    select: { id: true },
  });
  if (!business) throw new Error("Business not found");
  await assertMayTouchOwner(who.staff.role, business.id, input.staffId, null);

  if (!input.active) {
    // Don't lock the business out — refuse to deactivate the last owner.
    const staff = await db.staff.findFirst({
      where: { id: input.staffId, businessId: business.id },
    });
    if (!staff) return;
    if (staff.role === "owner") {
      const otherOwners = await db.staff.count({
        where: {
          businessId: business.id,
          role: "owner",
          active: true,
          NOT: { id: staff.id },
        },
      });
      if (otherOwners === 0) {
        throw new Error("Can't deactivate the last active owner");
      }
    }
  }

  await db.staff.updateMany({
    where: { id: input.staffId, businessId: business.id },
    data: { active: input.active },
  });
  revalidatePath(`/admin/${input.slug}/staff` as never);
}
