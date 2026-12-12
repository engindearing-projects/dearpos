"use server";

import { requirePermission } from "@/lib/auth";
import { db, Prisma } from "@dearpos/db";
import { parseTaxPercent } from "@dearpos/core";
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
