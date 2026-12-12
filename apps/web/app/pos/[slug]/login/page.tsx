import { db } from "@dearpos/db";
import Image from "next/image";
import { notFound, redirect } from "next/navigation";
import { LoginForm } from "./login-form";
import { readSession } from "@/lib/session";
import { safeNextPath } from "@/lib/auth";

export default async function LoginPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ next?: string; denied?: string }>;
}) {
  const { slug } = await params;
  const { next: rawNext, denied } = await searchParams;
  const next = safeNextPath(slug, rawNext);

  // Already signed in? Go on, unless the page they wanted needs someone
  // with more access (then let a manager sign in over the top).
  const existing = await readSession(slug);
  if (existing && !denied) redirect((next ?? `/pos/${slug}`) as never);

  const business = await db.business.findUnique({ where: { slug } });
  if (!business) notFound();

  const staff = await db.staff.findMany({
    where: { businessId: business.id, active: true },
    orderBy: { name: "asc" },
    select: { id: true, name: true, role: true },
  });

  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6 py-12">
      {business.logoUrl && (
        <Image
          src={business.logoUrl}
          alt={`${business.name} logo`}
          width={72}
          height={72}
          unoptimized
          className="mb-6 h-18 w-18 rounded-xl object-cover shadow-sm"
        />
      )}
      {denied && (
        <p className="mb-4 max-w-sm rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-center text-sm text-amber-900">
          That screen needs an owner or manager. Sign in as one to open it.
        </p>
      )}
      <LoginForm
        slug={slug}
        businessName={business.name}
        staff={staff}
        next={next}
      />
    </main>
  );
}
