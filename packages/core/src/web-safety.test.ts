import { describe, expect, test } from "bun:test";
import { DEV_SESSION_SECRET, resolveSessionSecret, safeNextPath } from "./web-safety";

describe("resolveSessionSecret", () => {
  test("uses a real secret", () => {
    const s = "x".repeat(40);
    expect(resolveSessionSecret({ DEARPOS_SECRET: s, NODE_ENV: "production" })).toBe(s);
  });

  test("falls back to the dev secret outside production", () => {
    expect(resolveSessionSecret({ NODE_ENV: "development" })).toBe(DEV_SESSION_SECRET);
    expect(resolveSessionSecret({ DEARPOS_SECRET: "short" })).toBe(DEV_SESSION_SECRET);
  });

  test("refuses to run in production without a secret, with a short one, or with the public dev one", () => {
    expect(() => resolveSessionSecret({ NODE_ENV: "production" })).toThrow("DEARPOS_SECRET");
    expect(() => resolveSessionSecret({ NODE_ENV: "production", DEARPOS_SECRET: "short" })).toThrow();
    expect(() =>
      resolveSessionSecret({ NODE_ENV: "production", DEARPOS_SECRET: DEV_SESSION_SECRET }),
    ).toThrow();
  });
});

describe("safeNextPath", () => {
  test("allows this shop's own screens", () => {
    expect(safeNextPath("cafe", "/admin/cafe")).toBe("/admin/cafe");
    expect(safeNextPath("cafe", "/admin/cafe/items/abc")).toBe("/admin/cafe/items/abc");
    expect(safeNextPath("cafe", "/kitchen/cafe")).toBe("/kitchen/cafe");
    expect(safeNextPath("cafe", "/admin/cafe/orders?status=paid")).toBe("/admin/cafe/orders?status=paid");
  });

  test.each([
    "https://evil.example/admin/cafe",
    "//evil.example/admin/cafe",
    "/admin/cafe-other",
    "/admin/other",
    "/admin/cafe/\\evil",
    "/admin/cafe/x\nSet-Cookie:",
    "/",
    "",
  ])("rejects %p", (next) => {
    expect(safeNextPath("cafe", next)).toBeNull();
  });

  test("rejects non-strings", () => {
    expect(safeNextPath("cafe", undefined)).toBeNull();
    expect(safeNextPath("cafe", ["/admin/cafe"])).toBeNull();
  });
});
