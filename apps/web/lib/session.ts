import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { resolveSessionSecret } from "@dearpos/core";

const COOKIE_PREFIX = "dearpos_sess_";
const TTL_HOURS = 12;

export type SessionPayload = {
  staffId: string;
  shiftId: string;
  businessId: string;
  // The location this register works for, picked at sign-in. Optional so
  // cookies issued before multi-location support still decode.
  locationId?: string | null;
  exp: number; // ms epoch
};

function secret(): string {
  // Throws in production when DEARPOS_SECRET is missing or weak.
  return resolveSessionSecret(process.env);
}

export function cookieName(slug: string) {
  return `${COOKIE_PREFIX}${slug}`;
}

function sign(data: string): string {
  return createHmac("sha256", secret()).update(data).digest("base64url");
}

export function encodeSession(payload: SessionPayload): string {
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${data}.${sign(data)}`;
}

export function decodeSession(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const [data, sig] = token.split(".");
  if (!data || !sig) return null;
  const expected = sign(data);
  if (expected.length !== sig.length) return null;
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  let payload: SessionPayload;
  try {
    payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
  return payload;
}

export const SESSION_TTL_MS = TTL_HOURS * 60 * 60 * 1000;

export async function readSession(slug: string): Promise<SessionPayload | null> {
  const jar = await cookies();
  return decodeSession(jar.get(cookieName(slug))?.value);
}
