const { chromium } = require("playwright");
const fs = require("fs");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const CHALLENGE_WORDS = [
  "captcha", "robot", "press & hold", "press and hold",
  "access denied", "verify you are human", "unusual traffic",
  "are you a human", "blocked", "px-captcha"
];

async function getProducts() {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/products?active=eq.true&select=*`,
    { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } }
  );
  if (!res.ok) throw new Error(`Supabase error: ${res.status} ${await res.text()}`);
  return res.json();
}

async function main() {
  fs.mkdirSync("diagnostics", { recursive: true });
  const products = await getProducts();
  console.log(`Found ${products.length} active products\n`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    locale: "en-US",
    viewport: { width: 1366, height: 900 }
  });

  const report = [];

  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const entry = { retailer: p.retailer, product: p.product_name, url: p.product_url };
    console.log(`=== [${i + 1}/${products.length}] ${p.retailer}: ${p.product_name} ===`);

    const page = await context.newPage();
    try {
      const response = await page.goto(p.product_url, {
        waitUntil: "domcontentloaded",
        timeout: 45000
      });
      await page.waitForTimeout(6000);

      entry.httpStatus = response ? response.status() : null;
      entry.finalUrl = page.url();
      entry.title = await page.title();

      const bodyText = await page.evaluate(() => document.body ? document.body.innerText : "");
      const lower = bodyText.toLowerCase();
      entry.challengeWordsFound = CHALLENGE_WORDS.filter(w => lower.includes(w));
      entry.bodyLength = bodyText.length;

      entry.jsonLdProductCount = await page.evaluate(() => {
        let count = 0;
        document.querySelectorAll('script[type="application/ld+json"]').forEach(s => {
          if (s.textContent.includes('"Product"')) count++;
        });
        return count;
      });

      const prices = bodyText.match(/\$\s?\d{1,4}(?:,\d{3})*(?:\.\d{2})?/g) || [];
      entry.visiblePrices = [...new Set(prices)].slice(0, 15);
      entry.mentionsPS5 = lower.includes("playstation") || lower.includes("ps5");
      entry.snippet = bodyText.replace(/\s+/g, " ").slice(0, 300);

      await page.screenshot({
        path: `diagnostics/${i + 1}-${p.retailer.replace(/\W/g, "")}.png`
      });
    } catch (err) {
      entry.error = err.message.split("\n")[0];
    }
    await page.close();

    console.log(JSON.stringify(entry, null, 2) + "\n");
    report.push(entry);
  }

  fs.writeFileSync("diagnostics/report.json", JSON.stringify(report, null, 2));
  await browser.close();
  console.log("Diagnostic run complete.");
}

main().catch(err => {
  console.error("Fatal error:", err.message);
  process.exit(1);
});
