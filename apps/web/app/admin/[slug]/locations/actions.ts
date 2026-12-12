"use server";

import { requirePermission } from "@/lib/auth";
import { db, Prisma } from "@dearpos/db";
import { parseReaderId, parseTaxPercent } from "@dearpos/core";
import { getProcessor } from "@/lib/payments";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");

function back(slug: string, error?: string): never {
  const q = error ? `?error=${encodeURIComponent(error)}` : "";
  redirect(`/admin/${slug}/locations${q}` as never);
}

// Adds a location (no id) or updates one. A blank tax rate means "use the
// business's default rate".
export async function saveLocation(formData: FormData) {
  const slug = str(formData.get("slug"));
  const who = await requirePermission(slug, "manageBusiness");
  const businessId = who.business.id;

  const id = str(formData.get("id")) || null;
  const name = str(formData.get("name")).trim();
  const address = str(formData.get("address")).trim() || null;
  const active = formData.get("active") === "on";

  let taxRate: number | null;
  try {
    taxRate = parseTaxPercent(str(formData.get("taxPercent")));
  } catch (err) {
    back(slug, (err as Error).message);
  }
  if (!name) back(slug, "A location needs a name");

  if (id) {
    const existing = await db.location.findFirst({ where: { id, businessId } });
    if (!existing) back(slug, "Location not found");
    if (existing.active && !active) {
      const otherActive = await db.location.count({
        where: { businessId, active: true, NOT: { id } },
      });
      if (otherActive === 0) back(slug, "Keep at least one location open");
    }
    await db.location.update({
      where: { id },
      data: {
        name,
        address,
        active,
        taxRate: taxRate == null ? null : new Prisma.Decimal(taxRate),
      },
    });
  } else {
    await db.location.create({
      data: {
        businessId,
        name,
        address,
        active: true,
        taxRate: taxRate == null ? null : new Prisma.Decimal(taxRate),
      },
    });
  }

  revalidatePath(`/admin/${slug}` as never, "layout");
  revalidatePath(`/pos/${slug}` as never, "layout");
  back(slug);
}

export async function saveBusinessTaxRate(formData: FormData) {
  const slug = str(formData.get("slug"));
  const who = await requirePermission(slug, "manageBusiness");

  let rate: number | null;
  try {
    rate = parseTaxPercent(str(formData.get("taxPercent")));
  } catch (err) {
    back(slug, (err as Error).message);
  }
  if (rate == null) back(slug, "Enter the default tax rate, like 9.1");

  await db.business.update({
    where: { id: who.business.id },
    data: { taxRate: new Prisma.Decimal(rate) },
  });
  revalidatePath(`/admin/${slug}` as never, "layout");
  revalidatePath(`/pos/${slug}` as never, "layout");
  back(slug);
}

// Registers a countertop card reader at a location. The reader ID comes
// from the processor's dashboard (Stripe: Terminal, Readers, tmr_...). When
// the processor is set up we ask it about the reader first, so a typo shows
// up here and not at the counter with a customer waiting.
export async function addReader(formData: FormData) {
  const slug = str(formData.get("slug"));
  const who = await requirePermission(slug, "manageBusiness");
  const businessId = who.business.id;

  const locationId = str(formData.get("locationId"));
  let name = str(formData.get("name")).trim();
  let readerId: string;
  try {
    readerId = parseReaderId(str(formData.get("readerId")));
  } catch (err) {
    back(slug, (err as Error).message);
  }

  const location = await db.location.findFirst({ where: { id: locationId, businessId } });
  if (!location) back(slug, "Pick a location for the reader");

  const taken = await db.terminal.findFirst({
    where: { stripeTerminalId: readerId, location: { businessId } },
  });
  if (taken) back(slug, `That reader is already set up as ${taken.name}`);

  const processor = getProcessor();
  if (processor.isConfigured() && processor.reader) {
    try {
      const info = await processor.reader.describe(readerId);
      if (!name) name = info.label;
    } catch (err) {
      back(slug, (err as Error).message);
    }
  }
  if (!name) back(slug, "Give the reader a name, like Front counter");

  await db.terminal.create({
    data: { locationId: location.id, name, stripeTerminalId: readerId },
  });
  revalidatePath(`/pos/${slug}` as never, "layout");
  back(slug);
}

export async function removeReader(formData: FormData) {
  const slug = str(formData.get("slug"));
  const who = await requirePermission(slug, "manageBusiness");
  const id = str(formData.get("id"));
  const terminal = await db.terminal.findFirst({
    where: { id, location: { businessId: who.business.id } },
  });
  if (!terminal) back(slug, "Reader not found");
  await db.terminal.delete({ where: { id: terminal.id } });
  revalidatePath(`/pos/${slug}` as never, "layout");
  back(slug);
}
