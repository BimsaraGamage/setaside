import { env } from "cloudflare:workers";
import { makeSignature } from "better-auth/crypto";
import { describe, expect, it, vi } from "vitest";
import { app } from "../../src/worker";
import { dbOf } from "../../src/worker/user-check";
import { practise, SECRET, warmUp } from "../../src/worker/warm-up";
import { call } from "./helpers";

// SAB-208: salary day is the first request a phone sends after weeks, so the Worker
// practises it while it starts up (its own time limit), on a stand-in database.

/** The live settings, with a real database that must not be touched. */
const untouchable = {
  ...env,
  DB: new Proxy({} as D1Database, {
    get(_, key) {
      throw new Error(`the practice touched the real database: ${String(key)}`);
    },
  }),
};

describe("the practice run at start-up (SAB-208)", () => {
  it("gets through the sign-in check and a whole salary day, off the real database", async () => {
    const done = await practise(app, untouchable);
    // The real app's route table is built and knows the route.
    expect(done.routes).toBeGreaterThan(1);
    // Its own made-up sign-in, made-up cycle: all the way to the write.
    expect(done.signedIn).toBe("practice");
    expect(done.salaryDay).toBe(201);
  });

  it("never stops the Worker from starting", async () => {
    const broken = {
      get router(): never {
        throw new Error("no");
      },
    };
    await expect(warmUp(broken, { ...untouchable, APP_URL: "" as Env["APP_URL"] })).resolves.toBeUndefined();
  });

  it("runs no request through the real app, so its sign-in never meets the stand-in", async () => {
    const run = vi.spyOn(app, "fetch");
    await practise(app, untouchable);
    expect(run).not.toHaveBeenCalled();
    run.mockRestore();
  });

  it("its made-up sign-in opens nothing in the real app", async () => {
    await practise(app, untouchable);
    for (const name of ["better-auth.session_token", "__Secure-better-auth.session_token"]) {
      const signed = encodeURIComponent(`practice.${await makeSignature("practice", SECRET)}`);
      expect((await call("/api/me", {}, `${name}=${signed}`)).status).toBe(401);
    }
  });
});

describe("the database handle", () => {
  it("is made once, not on every request", () => {
    expect(dbOf(env.DB)).toBe(dbOf(env.DB));
  });
});
