import type { Page } from "@playwright/test";
import { anonymous, baseURL, expect, expectClean, test, watchPage } from "./support";

/**
 * API routes want a bearer access token, not just the refresh cookie. Refresh
 * the way the client does (CSRF header from the cookie) and return auth
 * headers. page.request shares the context's cookie jar, so the rotated refresh
 * cookie is kept and the next page load still has a valid session.
 */
const CSRF_COOKIE = "packetchat_csrf";

async function apiHeaders(page: Page): Promise<Record<string, string>> {
  const cookies = await page.context().cookies(baseURL);
  const csrf = cookies.find((cookie) => cookie.name === CSRF_COOKIE)?.value;
  const refreshed = await page.request.post("/api/auth/refresh", {
    data: {},
    headers: { Origin: baseURL, ...(csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {}) }
  });
  expect(refreshed.ok(), `refresh: ${refreshed.status()}`).toBe(true);
  const { accessToken } = (await refreshed.json()) as { accessToken: string };
  return { Authorization: `Bearer ${accessToken}`, Origin: baseURL, ...(csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {}) };
}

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
  const response = await page.request.get("/api/projects", { headers: await apiHeaders(page) });
  expect(response.status()).toBe(200);
  expect(response.headers()["content-security-policy"]).toBeUndefined();
  expect(response.headers()["x-frame-options"]).toBe("DENY");
});

test("a shared conversation renders for a signed-out visitor under the page policy", async ({ page, browser }) => {
  const headers = await apiHeaders(page);
  const created = await page.request.post("/api/conversations", { data: { title: "CSP share check" }, headers });
  expect(created.status()).toBe(201);
  const { conversation } = (await created.json()) as { conversation: { id: string } };

  try {
    const shared = await page.request.post(`/api/conversations/${conversation.id}/share`, { headers });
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
    await page.request.delete(`/api/conversations/${conversation.id}`, { headers });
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
