
const { chromium } = require("playwright");

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error("Missing Supabase GitHub Secrets.");
}

async function getProducts() {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/products?active=eq.true&select=*`,
    {
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`
      }
    }
  );

  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

async function extractProductPrice(page) {
  return page.evaluate(() => {
    const candidates = [];

    function inspect(value) {
      if (!value || typeof value !== "object") return;

      if (Array.isArray(value)) {
        value.forEach(inspect);
        return;
      }

      const type = value["@type"];
      const types = Array.isArray(type) ? type : [type];

      if (types.includes("Product")) {
        const name = value.name || "";
        const offers = Array.isArray(value.offers)
          ? value.offers
          : [value.offers];

        for (const offer of offers) {
          if (!offer) continue;

          const price = Number(
            offer.price ?? offer.lowPrice ??
            offer.priceSpecification?.price
          );

          if (
            /playstation|ps5/i.test(name) &&
            Number.isFinite(price) &&
            price > 0 &&
            price < 3000
          ) {
            candidates.push({
              name,
              price,
              availability: offer.availability || "unknown"
            });
          }
        }
      }

      Object.values(value).forEach(inspect);
    }

    document.querySelectorAll(
      'script[type="application/ld+json"]'
    ).forEach(script => {
      try {
        inspect(JSON.parse(script.textContent));
      } catch {}
    });

    return candidates;
  });
}

async function savePrice(product, result) {
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/price_checks`,
    {
      method: "POST",
      headers: {
        apikey: SUPABASE_KEY,
        Authorization: `Bearer ${SUPABASE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal"
      },
      body: JSON.stringify({
        product_id: product.id,
        price: result.price,
        availability: String(result.availability)
      })
    }
  );

  if (!response.ok) {
    throw new Error(await response.text());
  }
}

async function main() {
  const browser = await chromium.launch({ 
    headless: true,
  args: ["--disable-http2"]
  });
  const products = await getProducts();

  try {
    for (const product of products) {
      const page = await browser.newPage();

      try {
        console.log(`Checking ${product.retailer}: ${product.product_name}`);

        await page.goto(product.product_url, {
          waitUntil: "domcontentloaded",
          timeout: 45000
        });

        await page.waitForTimeout(3000);

        const results = await extractProductPrice(page);

        // Require exactly one matching product price.
        // Ambiguous search results are deliberately skipped.
        if (results.length !== 1) {
          console.log(
            `Skipped: ${results.length} matching prices found.`
          );
          continue;
        }

        const result = results[0];

        console.log(
          `Found ${result.name}: $${result.price}`
        );

        await savePrice(product, result);
        console.log("Price saved.");

      } catch (error) {
        console.log(`Could not check listing: ${error.message}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
