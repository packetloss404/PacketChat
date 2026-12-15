import { anonymous, expect, expectClean, test, watchPage } from "./support";

function nonceOf(policy: string | undefined): string {
  const match = policy?.match(/script-src [^;]*'nonce-([^']+)'/);
  expect(match, `script nonce in CSP: ${policy}`).not.toBeNull();
  return match![1];
}

test("pages send a nonce script policy and every script carries the nonce", async ({ page }) => {
  const problems = watchPage(page);

  const response = await page.goto("/chat");
  const policy = response?.headers()["content-security-policy"];
  expect(policy).toContain("'strict-dynamic'");
  expect(policy).not.toContain("'unsafe-inline' 'nonce");
  expect(policy).toContain("frame-ancestors 'self'");
  const nonce = nonceOf(policy);

  await expect(page.locator("main#main-content")).toBeVisible();
  // Browsers hide the nonce attribute after parsing; the property keeps it.
  const scripts = await page.evaluate(() =>
    Array.from(document.scripts).map((script) => ({ src: script.src, nonce: script.nonce }))
  );
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) {
    expect(script.nonce, `nonce on ${script.src || "inline script"}`).toBe(nonce);
  }

  expectClean(problems);
});

test("each page response gets a fresh nonce", async ({ page }) => {
  const first = await page.request.get("/chat");
  const second = await page.request.get("/chat");
  expect(nonceOf(first.headers()["content-security-policy"])).not.toBe(
    nonceOf(second.headers()["content-security-policy"])
  );
});

test("API responses keep their own headers and carry no page policy", async ({ page }) => {
  const response = await page.request.get("/api/projects");
  expect(response.status()).toBe(200);
  expect(response.headers()["content-security-policy"]).toBeUndefined();
  expect(response.headers()["x-frame-options"]).toBe("DENY");
});

test("a shared conversation renders for a signed-out visitor under the page policy", async ({ page, browser }) => {
  const created = await page.request.post("/api/conversations", { data: { title: "CSP share check" } });
  expect(created.status()).toBe(201);
  const { conversation } = (await created.json()) as { conversation: { id: string } };

  try {
    const shared = await page.request.post(`/api/conversations/${conversation.id}/share`);
    expect(shared.ok()).toBe(true);
    const { share } = (await shared.json()) as { share: { token: string } };

    const context = await browser.newContext();
    try {
      const visitor = await context.newPage();
      const problems = watchPage(visitor);
      const response = await visitor.goto(`/share/${share.token}`);
      nonceOf(response?.headers()["content-security-policy"]);
      await expect(visitor.getByRole("heading", { name: "CSP share check" })).toBeVisible();
      await expect(visitor.getByText("This conversation has no messages yet.")).toBeVisible();
      expectClean(problems);
    } finally {
      await context.close();
    }
  } finally {
    await page.request.delete(`/api/conversations/${conversation.id}`);
  }
});

anonymous("the login page loads under the page policy without violations", async ({ page }) => {
  const problems = watchPage(page);
  const response = await page.goto("/login");
  nonceOf(response?.headers()["content-security-policy"]);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expectClean(problems);
});
