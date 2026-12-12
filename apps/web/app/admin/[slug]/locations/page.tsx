import { db } from "@dearpos/db";
import { notFound } from "next/navigation";
import { requirePagePermission } from "@/lib/auth";
import { getProcessor } from "@/lib/payments";
import { addReader, removeReader, saveBusinessTaxRate, saveLocation } from "./actions";

// Decimal rate (0.091) -> "9.1" for the percent field.
const pct = (d: { toString(): string } | null | undefined) =>
  d == null ? "" : String(Math.round(Number(d.toString()) * 1000000) / 10000);

const input =
  "mt-1 block w-full rounded-md border border-[color:var(--color-foreground)]/15 bg-white/60 px-3 py-2";

export default async function LocationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { slug } = await params;
  await requirePagePermission(slug, "manageBusiness", `/admin/${slug}/locations`);
  const { error } = await searchParams;

  const business = await db.business.findUnique({
    where: { slug },
    include: {
      locations: {
        orderBy: { createdAt: "asc" },
        include: { terminals: { orderBy: { createdAt: "asc" } } },
      },
    },
  });
  if (!business) notFound();
  const processor = getProcessor();
  const readersReady = processor.isConfigured() && Boolean(processor.reader);
  const openLocations = business.locations.filter((l) => l.active);

  return (
    <section className="space-y-8">
      <div>
        <h2 className="font-[family-name:var(--font-display)] text-2xl font-semibold">
          Locations and tax
        </h2>
        <p className="mt-1 text-sm text-[color:var(--color-muted)]">
          Each register picks its location at sign-in. Sales, order tickets and
          the Z-report are kept per location. Leave a location&rsquo;s tax rate
          blank to use the default. Check your rate with your state&rsquo;s
          revenue department; rates change, often on January 1.
        </p>
        {error && (
          <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
            {error}
          </p>
        )}
      </div>

      <form
        action={saveBusinessTaxRate}
        className="flex flex-wrap items-end gap-3 rounded-lg border border-[color:var(--color-foreground)]/10 bg-white/40 p-4"
      >
        <input type="hidden" name="slug" value={slug} />
        <label className="text-sm">
          Default tax rate (%)
          <input
            name="taxPercent"
            defaultValue={pct(business.taxRate)}
            inputMode="decimal"
            className={input}
            required
          />
        </label>
        <button className="rounded-md bg-[color:var(--color-accent)] px-4 py-2 text-sm font-semibold text-white">
          Save default
        </button>
      </form>

      <ul className="space-y-4">
        {business.locations.map((l) => (
          <li key={l.id}>
            <form
              action={saveLocation}
              className="grid gap-3 rounded-lg border border-[color:var(--color-foreground)]/10 bg-white/40 p-4 sm:grid-cols-[2fr_3fr_1fr_auto_auto] sm:items-end"
            >
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="id" value={l.id} />
              <label className="text-sm">
                Name
                <input name="name" defaultValue={l.name} className={input} required />
              </label>
              <label className="text-sm">
                Address
                <input name="address" defaultValue={l.address ?? ""} className={input} />
              </label>
              <label className="text-sm">
                Tax %
                <input
                  name="taxPercent"
                  defaultValue={pct(l.taxRate)}
                  placeholder={pct(business.taxRate)}
                  inputMode="decimal"
                  className={input}
                />
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="active" defaultChecked={l.active} />
                Open
              </label>
              <button className="rounded-md border border-[color:var(--color-foreground)]/15 px-4 py-2 text-sm font-medium hover:bg-[color:var(--color-foreground)]/5">
                Save
              </button>
            </form>
          </li>
        ))}
      </ul>

      <form
        action={saveLocation}
        className="grid gap-3 rounded-lg border border-dashed border-[color:var(--color-foreground)]/20 p-4 sm:grid-cols-[2fr_3fr_1fr_auto] sm:items-end"
      >
        <input type="hidden" name="slug" value={slug} />
        <label className="text-sm">
          New location
          <input name="name" placeholder="Wonder Market counter" className={input} required />
        </label>
        <label className="text-sm">
          Address
          <input name="address" className={input} />
        </label>
        <label className="text-sm">
          Tax %
          <input
            name="taxPercent"
            placeholder={pct(business.taxRate)}
            inputMode="decimal"
            className={input}
          />
        </label>
        <button className="rounded-md bg-[color:var(--color-accent)] px-4 py-2 text-sm font-semibold text-white">
          Add location
        </button>
      </form>
      <div className="space-y-4">
        <div>
          <h3 className="font-[family-name:var(--font-display)] text-xl font-semibold">
            Card readers
          </h3>
          <p className="mt-1 text-sm text-[color:var(--color-muted)]">
            Add each countertop reader with the ID from Stripe&rsquo;s Terminal
            page (it starts with tmr_). Registers send card sales to it.
            {!readersReady &&
              " Card payments aren't set up yet, so readers can be listed but not used until the processor's keys are added."}
          </p>
        </div>

        <ul className="space-y-2">
          {business.locations.flatMap((l) =>
            l.terminals.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[color:var(--color-foreground)]/10 bg-white/40 px-4 py-3 text-sm"
              >
                <span>
                  <span className="font-medium">{t.name}</span>
                  <span className="text-[color:var(--color-muted)]"> at {l.name}</span>
                  {t.stripeTerminalId && (
                    <span className="ml-2 font-mono text-xs text-[color:var(--color-muted)]">
                      {t.stripeTerminalId}
                    </span>
                  )}
                </span>
                <form action={removeReader}>
                  <input type="hidden" name="slug" value={slug} />
                  <input type="hidden" name="id" value={t.id} />
                  <button className="rounded-md border border-[color:var(--color-foreground)]/15 px-3 py-1.5 text-sm hover:bg-[color:var(--color-foreground)]/5">
                    Remove
                  </button>
                </form>
              </li>
            )),
          )}
        </ul>

        <form
          action={addReader}
          className="grid gap-3 rounded-lg border border-dashed border-[color:var(--color-foreground)]/20 p-4 sm:grid-cols-[2fr_2fr_2fr_auto] sm:items-end"
        >
          <input type="hidden" name="slug" value={slug} />
          <label className="text-sm">
            Location
            <select name="locationId" className={input} required>
              {openLocations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            Reader name
            <input name="name" placeholder="Front counter" className={input} />
          </label>
          <label className="text-sm">
            Reader ID
            <input name="readerId" placeholder="tmr_..." className={input} required />
          </label>
          <button className="rounded-md bg-[color:var(--color-accent)] px-4 py-2 text-sm font-semibold text-white">
            Add reader
          </button>
        </form>
      </div>
    </section>
  );
}
