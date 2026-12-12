// Small security checks used by the web app, kept here so they're unit-tested.

export const DEV_SESSION_SECRET = "dearpos-dev-only-do-not-ship-this-secret";

// Session cookies are signed with DEARPOS_SECRET. The dev fallback is public
// (it's in the source), so anyone could forge a session with it: refuse to
// run in production without a real secret instead of silently using it.
export function resolveSessionSecret(env: {
  DEARPOS_SECRET?: string;
  NODE_ENV?: string;
}): string {
  const s = env.DEARPOS_SECRET;
  if (s && s.length >= 16 && s !== DEV_SESSION_SECRET) return s;
  if (env.NODE_ENV === "production") {
    throw new Error(
      "DEARPOS_SECRET must be set to a random value of at least 16 characters " +
        "(for example: openssl rand -base64 48)",
    );
  }
  return DEV_SESSION_SECRET;
}

// Only this business's own screens may be a post-sign-in destination, so a
// crafted `?next=` link can't bounce staff to another site or shop.
export function safeNextPath(slug: string, next: unknown): string | null {
  if (typeof next !== "string" || !slug) return null;
  if (next.includes("//") || next.includes("\\") || /[\s\x00-\x1f]/.test(next)) {
    return null;
  }
  const allowed = [`/admin/${slug}`, `/kitchen/${slug}`, `/pos/${slug}`];
  return allowed.some(
    (p) => next === p || next.startsWith(`${p}/`) || next.startsWith(`${p}?`),
  )
    ? next
    : null;
}
