import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "../../src/worker/auth";

// Google sign-in, start to end, with a stand-in for Google's own answers: the
// sign-in library is updated often, and this is the way back in when a passkey is lost.
const ORIGIN = "https://google.setaside.test";
const googleEnv = {
  ...env,
  BETTER_AUTH_SECRET: "a-secret-only-for-this-test-0123456789",
  ALLOWED_EMAILS: "me@example.com",
  GOOGLE_CLIENT_ID: "test-client",
  GOOGLE_CLIENT_SECRET: "test-client-secret",
} as Env;

const base64url = (value: object) =>
  btoa(JSON.stringify(value)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

/** What Google's token address answers for this account. */
function googleAnswersFor(email: string) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: "test-client",
    sub: `google-${email}`,
    email,
    email_verified: true,
    name: "Test person",
    iat: now,
    exp: now + 3600,
  };
  const idToken = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url(claims)}.c2ln`;
  const fetchStub = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://oauth2.googleapis.com/token")) throw new Error(`unexpected call: ${url}`);
    return Response.json({ access_token: "t", id_token: idToken, token_type: "Bearer", expires_in: 3600 });
  });
  vi.stubGlobal("fetch", fetchStub);
  return fetchStub;
}

function send(path: string, init: RequestInit = {}, cookie = "") {
  const headers = new Headers({ origin: ORIGIN, "content-type": "application/json", cookie });
  const request = new Request(`${ORIGIN}${path}`, { ...init, headers, redirect: "manual" });
  return getAuth(googleEnv, request).handler(request);
}

const cookies = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

async function signInWithGoogle(email: string) {
  const fetchStub = googleAnswersFor(email);
  const start = await send("/api/auth/sign-in/social", {
    method: "POST",
    body: JSON.stringify({ provider: "google", callbackURL: "/", errorCallbackURL: "/" }),
  });
  expect(start.status).toBe(200);
  const google = new URL((await start.json<{ url: string }>()).url);
  const back = await send(
    `/api/auth/callback/google?code=a-code&state=${google.searchParams.get("state")}`,
    {},
    cookies(start),
  );
  return { google, back, fetchStub };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Google sign-in", () => {
  it("sends the person to Google with basic scopes and lets an allowed account in", async () => {
    const { google, back, fetchStub } = await signInWithGoogle("me@example.com");
    expect(google.origin).toBe("https://accounts.google.com");
    expect(google.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/callback/google`);
    // The library names its own defaults and ours: the same three, twice.
    expect(new Set(google.searchParams.get("scope")?.split(" "))).toEqual(
      new Set(["openid", "email", "profile"]),
    );
    expect(back.status).toBe(302);
    expect(back.headers.get("location")).not.toContain("error");
    expect(fetchStub).toHaveBeenCalledTimes(1);

    const session = await send("/api/auth/get-session", {}, cookies(back));
    expect(await session.json()).toMatchObject({ user: { email: "me@example.com" } });
  });

  it("the same account comes back as the same user", async () => {
    await signInWithGoogle("me@example.com");
    await signInWithGoogle("me@example.com");
    const row = await env.DB.prepare("select count(*) as n from user where email = 'me@example.com'").first<{
      n: number;
    }>();
    expect(row?.n).toBe(1);
  });

  it("refuses an account that isn't on the list", async () => {
    const { back } = await signInWithGoogle("stranger@example.com");
    expect(back.headers.get("location")).toContain("error=not_allowed");
    const row = await env.DB.prepare(
      "select count(*) as n from user where email = 'stranger@example.com'",
    ).first<{ n: number }>();
    expect(row?.n).toBe(0);
  });
});
