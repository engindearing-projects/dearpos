import { db } from "@dearpos/db";
import { can, getProfile, safeNextPath, type Permission } from "@dearpos/core";

export { safeNextPath };
import { redirect } from "next/navigation";
import { readSession, type SessionPayload } from "@/lib/session";

// Staff sign in once at the register with their PIN. The same signed cookie
// (scoped to the business slug) opens the admin and kitchen screens for the
// roles allowed to use them; see `can()` in @dearpos/core for the matrix.

export type SignedInStaff = {
  session: SessionPayload;
  business: NonNullable<Awaited<ReturnType<typeof db.business.findUnique>>>;
  staff: { id: string; name: string; role: string };
};

export async function getSignedInStaff(slug: string): Promise<SignedInStaff | null> {
  const session = await readSession(slug);
  if (!session) return null;
  const business = await db.business.findUnique({ where: { slug } });
  if (!business || business.id !== session.businessId) return null;
  // Re-read the staff row every time so deactivating someone or changing
  // their role takes effect at once, not when their cookie expires.
  const staff = await db.staff.findFirst({
    where: { id: session.staffId, businessId: business.id, active: true },
    select: { id: true, name: true, role: true },
  });
  if (!staff) return null;
  return { session, business, staff };
}

export function staffCan(who: SignedInStaff, permission: Permission): boolean {
  let profile;
  try {
    profile = getProfile(who.business.profile);
  } catch {
    profile = undefined;
  }
  return can(who.staff.role, permission, profile);
}

export class NotAllowedError extends Error {
  constructor(message = "You don't have access to that. Ask a manager.") {
    super(message);
    this.name = "NotAllowedError";
  }
}

// For server actions: throws instead of redirecting, so the caller's form
// shows the message.
export async function requirePermission(
  slug: string,
  permission: Permission,
): Promise<SignedInStaff> {
  const who = await getSignedInStaff(slug);
  if (!who) throw new NotAllowedError("Not signed in");
  if (!staffCan(who, permission)) throw new NotAllowedError();
  return who;
}

// For pages: sends anyone not signed in to the PIN screen (and back here
// afterwards); signed-in staff without the permission get a plain refusal.
export async function requirePagePermission(
  slug: string,
  permission: Permission,
  returnTo: string,
): Promise<SignedInStaff> {
  const who = await getSignedInStaff(slug);
  if (!who) {
    redirect(
      `/pos/${slug}/login?next=${encodeURIComponent(returnTo)}` as never,
    );
  }
  if (!staffCan(who, permission)) {
    redirect(`/pos/${slug}/login?denied=1&next=${encodeURIComponent(returnTo)}` as never);
  }
  return who;
}
