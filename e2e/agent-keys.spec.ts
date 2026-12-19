import { expect, test } from "@playwright/test";
import { signInFreshToToday } from "./helpers";

// Journey: agent keys (ADR 0005, spec 13). Make a key in Settings, an agent saves a
// spend with it, the key shows as used, Remove stops it.

test("agent keys: make one, an agent saves a spend with it, remove it", async ({ page }) => {
  await signInFreshToToday(page);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings" }).click();
  const section = page.getByRole("region", { name: "Agent keys" });

  await section.getByLabel("Name for a new key").fill("Claude");
  await section.getByRole("button", { name: "+ Make a key" }).click();
  const shown = section.getByLabel("New agent key");
  await expect(shown).toHaveValue(/^sa_agent_/);
  const key = await shown.inputValue();
  await expect(section).toContainText("not used yet");

  // The agent: sends the key (the agent part takes no session).
  const choices = await page.request.get("/api/agent/choices", {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(choices.status()).toBe(200);
  const { today } = await choices.json();
  const saved = await page.request.post("/api/agent/spends", {
    headers: { authorization: `Bearer ${key}` },
    data: { id: crypto.randomUUID(), spentOn: today, amountMinor: 56_000, note: "Ice cream" },
  });
  expect(saved.status()).toBe(201);

  await section.getByRole("button", { name: "Done" }).click();
  await expect(shown).toBeHidden();
  const list = await (await page.request.get("/api/agent-keys")).json();
  expect(list.keys[0].lastUsedAt).not.toBeNull();

  await section.getByRole("button", { name: "Remove" }).click();
  await expect(section.getByRole("button", { name: "Remove" })).toHaveCount(0);
  const after = await page.request.get("/api/agent/choices", {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(after.status()).toBe(401);
});
