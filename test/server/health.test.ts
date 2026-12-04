import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("GET /api/health", () => {
  it("answers and reaches the database", async () => {
    const res = await exports.default.fetch("https://setaside.test/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ app: "setaside", database: true });
  });

  it("names the build on every answer, signed in or not (SAB-92)", async () => {
    const health = await exports.default.fetch("https://setaside.test/api/health");
    expect(health.headers.get("x-setaside-build")).toBe("1");
    const refused = await exports.default.fetch("https://setaside.test/api/current");
    expect(refused.status).toBe(401);
    expect(refused.headers.get("x-setaside-build")).toBe("1");
    const auth = await exports.default.fetch("https://setaside.test/api/auth/get-session");
    expect(auth.headers.get("x-setaside-build")).toBe("1");
  });

  it("has the first migration applied", async () => {
    const { env } = await import("cloudflare:workers");
    const row = await env.DB.prepare("select count(*) as n from app_meta").first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});
