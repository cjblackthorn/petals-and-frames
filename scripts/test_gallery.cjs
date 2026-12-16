"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const ORIGIN = "http://127.0.0.1:4173";
const URL = ORIGIN + "/portfolio.html";
const CSP = "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self'; style-src-attr 'none'; img-src 'self'; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'";
const PAGES = ["index", "about", "collections", "contact", "portfolio", "pricing", "prints", "sessions", "testimonials"];

async function installLocalPolicy(context) {
  await context.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", e => window.__cspViolations.push(e.effectiveDirective + ": " + e.blockedURI));
  });
  await context.route("**/*", async route => {
    if (!route.request().url().startsWith(ORIGIN + "/") || route.request().method() !== "GET") return route.abort();
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch({ maxRedirects: 0 });
    return route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": CSP } });
  });
}

async function checkPageStyles(page) {
  for (const name of PAGES) {
    assert.equal((await page.goto(ORIGIN + "/" + name + ".html")).status(), 200);
    await page.waitForFunction(() => document.getElementById("year")?.textContent === String(new Date().getFullYear()));
    const checks = await page.evaluate(() => ({
      inline: document.querySelectorAll("[style], [onerror], script:not([src])").length,
      pads: [...document.querySelectorAll(".pad-bottom-4, .pad-bottom-5")].map(el => [getComputedStyle(el).paddingBottom, parseFloat(getComputedStyle(document.documentElement).fontSize) * (el.matches(".pad-bottom-4") ? 4 : 5) + "px"]),
      centers: [...document.querySelectorAll(".hero-actions-center")].map(el => getComputedStyle(el).justifyContent),
      previews: [...document.querySelectorAll(".preview-tile")].map(el => getComputedStyle(el).backgroundImage),
      violations: window.__cspViolations
    }));
    assert.equal(checks.inline, 0, name);
    for (const [actual, expected] of checks.pads) assert.equal(actual, expected, name);
    for (const value of checks.centers) assert.equal(value, "center", name);
    if (name === "index") {
      const files = ["snow-burgundy-smiling-close.jpg", "pink-rose-bee-backlit.jpg", "jellyfish-magenta-art-print.jpg", "haystack-rock-dramatic-sky.jpg"];
      assert.equal(checks.previews.length, files.length);
      for (const [i, file] of files.entries()) assert.ok(checks.previews[i].includes(ORIGIN + "/_gallery/") && checks.previews[i].includes(file) && checks.previews[i].includes("linear-gradient"), file);
    }
    assert.deepEqual(checks.violations, [], name);
  }
}

async function testViewport(browser, mobile) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 } });
  await installLocalPolicy(context);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await checkPageStyles(page);
  const response = await page.goto(URL, { waitUntil: "domcontentloaded", timeout: 20000 });
  assert.equal(response.status(), 200);
  const tiles = page.locator(".gallery-item");
  assert.equal(await tiles.count(), 35);
  const opener = page.locator('[data-gallery-index="0"]').first();
  await opener.click();
  const dialog = page.locator(".lightbox");
  assert.equal(await dialog.getAttribute("aria-hidden"), "false");
  assert.equal(await page.locator(".lightbox-dialog").getAttribute("aria-modal"), "true");
  await page.waitForFunction(() => document.activeElement?.matches(".lightbox-close"), null, { timeout: 3000 });
  assert.equal(await page.locator(".lightbox-close").evaluate(el => document.activeElement === el), true);
  assert.equal(await page.locator(".lightbox-caption h3").innerText(), "Burgundy Snow Portrait");

  if (mobile) {
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".lightbox-close").evaluate(el => document.activeElement === el), true);
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator(".lightbox-close").evaluate(el => document.activeElement === el), true);
  } else {
    await page.keyboard.press("Shift+Tab");
    assert.equal(await page.locator(".lightbox-next").evaluate(el => document.activeElement === el), true);
    await page.keyboard.press("Tab");
    assert.equal(await page.locator(".lightbox-close").evaluate(el => document.activeElement === el), true);
  }

  await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator(".lightbox-caption h3").innerText(), "Winter Smile");
  await page.keyboard.press("Escape");
  assert.equal(await dialog.getAttribute("aria-hidden"), "true");
  assert.equal(await opener.evaluate(el => document.activeElement === el), true);

  await page.locator('[data-filter="Florals & Details"]').click();
  assert.equal(await tiles.count(), 2);
  const filteredOpener = page.locator('[data-gallery-index="0"]').first();
  await filteredOpener.click();
  assert.equal(await page.locator(".lightbox-caption h3").innerText(), "Bee in Rose");
  await page.locator(".lightbox-close").click();
  assert.equal(await filteredOpener.evaluate(el => document.activeElement === el), true);
  assert.deepEqual(await page.evaluate(() => window.__cspViolations), []);
  // Deliberate local image failure, including after redraw. No outbound services.
  await context.route("**/_gallery/portraits-snow/snow-burgundy-wide-negative-space.jpg", route => route.abort());
  await page.reload();
  const missing = page.locator(".gallery-item.image-missing .gallery-placeholder").first();
  await missing.waitFor({ state: "visible" });
  await page.locator('[data-filter="Florals & Details"]').click();
  await page.locator('[data-filter="All"]').click();
  await missing.waitFor({ state: "visible" });
  assert.deepEqual(await page.evaluate(() => window.__cspViolations), []);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("PASS " + (mobile ? "mobile" : "desktop") + ": 9 pages, styles, year, strict CSP, image fallback, gallery filters, dialog focus, Tab containment, arrow navigation, Escape and focus restoration");
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await testViewport(browser, false);
    await testViewport(browser, true);
    console.log("PASS: all Petal & Frame gallery tests; no forms or external services invoked");
  } finally {
    await browser.close();
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
