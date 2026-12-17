// Creates a Stripe Checkout Session for Precious Threads.
// Two request shapes:
//  - Buy Now (single item): {name, price_cents, sku}
//  - Cart: {items: [{sku, qty, price_cents?}]}
//
// Prices are looked up in products.json ON THE SERVER — the browser
// never sets the price. products.json `price` is the STORE price
// (Honeydew cost x 2); supplier cost is in the `cost` field.
// A client-sent price must match the catalog price or the request
// is rejected.
//
// Env var required in Vercel project settings: STRIPE_SECRET_KEY
// (Mercy to confirm in writing: same restricted key as Little
// Luxuries / Crystal Camellia, or a separate Stripe account.)
const Stripe = require("stripe");
const fs = require("fs");
const path = require("path");

const MAX_ITEMS = 50;   // distinct lines in one order
const MAX_QTY = 99;     // units of one line

let catalogCache = null;

function toCents(v) {
  const n = Math.round(parseFloat(v) * 100);
  return Number.isFinite(n) ? n : 0;
}

function bad(res, status, message) {
  res.status(status).json({ error: message });
}

// products.json ships with the function (vercel.json includeFiles).
// If the bundled copy is missing, fetch it from this deployment's
// own public files instead.
async function loadCatalog(host) {
  if (catalogCache) return catalogCache;
  const readJson = (p) => {
    try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return null; }
  };
  let products = null;
  const bases = [path.join(__dirname, ".."), process.cwd(), __dirname];
  for (const b of bases) {
    if (!products) products = readJson(path.join(b, "products.json"));
    if (products) break;
  }
  if (!products && host) {
    try {
      const r = await fetch("https://" + host + "/products.json");
      if (r.ok) products = await r.json();
    } catch (e) { /* fall through to the error below */ }
  }
  if (!Array.isArray(products)) throw new Error("catalog unavailable");
  catalogCache = { products };
  return catalogCache;
}

// Validate a cart payload against the catalog. Returns
// {lines, subtotalCents} or throws {status, message}.
function resolveCart(body, catalog) {
  const items = body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw { status: 400, message: "Cart is empty." };
  }
  const bySku = new Map();
  for (const p of catalog.products) bySku.set(p.sku, p);

  // Merge duplicate lines (same SKU) before pricing.
  const merged = new Map();
  for (const raw of items) {
    if (!raw || typeof raw !== "object") throw { status: 400, message: "Bad cart item." };
    const sku = String(raw.sku || "").slice(0, 80);
    const qty = Number(raw.qty);
    if (!sku || !Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) {
      throw { status: 400, message: "Bad cart item." };
    }
    const prev = merged.get(sku);
    if (prev) {
      prev.qty += qty;
      if (prev.qty > MAX_QTY) throw { status: 400, message: "Bad cart item." };
      if (raw.price_cents != null) prev.priceCents = raw.price_cents;
    } else {
      merged.set(sku, { sku, qty, priceCents: raw.price_cents });
    }
  }

  const lines = [];
  let subtotalCents = 0;
  for (const it of merged.values()) {
    const product = bySku.get(it.sku);
    if (!product) throw { status: 400, message: "Unknown item in cart." };
    let unitCents;
    if (it.priceCents != null) {
      unitCents = Math.round(Number(it.priceCents));
      if (unitCents !== toCents(product.price)) {
        throw { status: 400, message: "Price does not match the item." };
      }
    } else {
      unitCents = toCents(product.price);
    }
    if (!unitCents || unitCents < 50 || unitCents > 1000000) {
      throw { status: 400, message: "Bad cart item." };
    }
    subtotalCents += unitCents * it.qty;
    lines.push({
      name: product.name,
      unitCents,
      qty: it.qty,
      sku: it.sku,
    });
  }
  return { lines, subtotalCents };
}

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed" });
    return;
  }
  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (e) { body = {}; }
  }
  if (!body || typeof body !== "object") body = {};

  // Origin comes from the storefront that called us; fall back to this
  // deployment's own host so success/cancel links stay on this store.
  const host = req.headers.host ? "https://" + req.headers.host : "https://preciousthreads.shop";
  const origin = (req.headers.origin || host).replace(/\/$/, "");

  let lineItems;
  let subtotalCents = 0;
  let sessionMeta = {};
  try {
    const catalog = await loadCatalog(req.headers.host);
    const bySku = new Map();
    for (const p of catalog.products) bySku.set(p.sku, p);
    if (Array.isArray(body.items)) {
      // ---- Cart checkout ----
      const resolved = resolveCart(body, catalog);
      lineItems = resolved.lines.map((l) => ({
        price_data: {
          currency: "usd",
          product_data: { name: l.name.slice(0, 200), metadata: { sku: l.sku } },
          unit_amount: l.unitCents,
        },
        quantity: l.qty,
      }));
      subtotalCents = resolved.subtotalCents;
      sessionMeta = { order_type: "cart" };
    } else {
      // ---- Buy Now (single item), price validated against the catalog ----
      const name = String(body.name || "").slice(0, 200);
      const priceCents = Math.round(Number(body.price_cents));
      const sku = String(body.sku || "").slice(0, 80);
      if (!name || !priceCents || priceCents < 50 || priceCents > 1000000) {
        bad(res, 400, "Bad product.");
        return;
      }
      const product = bySku.get(sku);
      if (!product) { bad(res, 400, "Unknown item."); return; }
      if (priceCents !== toCents(product.price)) {
        bad(res, 400, "Price does not match the item.");
        return;
      }
      lineItems = [
        {
          price_data: {
            currency: "usd",
            product_data: { name: product.name.slice(0, 200), metadata: { sku } },
            unit_amount: priceCents,
          },
          quantity: 1,
        },
      ];
      subtotalCents = priceCents;
      sessionMeta = { order_type: "single" };
    }
  } catch (err) {
    if (err && err.status) { bad(res, err.status, err.message); return; }
    bad(res, 500, "Checkout is not available right now.");
    return;
  }

  // Referral discounts approved by Mercy 2026-12-17: FAMILY15 (son's
  // referrals) / BRENDA15 (sister Brenda's referrals) = 15% off paid
  // items. Validated on the server. NOTE: checkout still needs
  // STRIPE_SECRET_KEY in Vercel before any of this can run live.
  const promo = String(body.promo_code || "").trim().toUpperCase();
  if (promo) {
    if (promo !== "FAMILY15" && promo !== "BRENDA15") {
      bad(res, 400, "That discount code was not recognized.");
      return;
    }
    for (const li of lineItems) {
      if (li.price_data.unit_amount > 0) {
        li.price_data.unit_amount = Math.max(50, Math.round(li.price_data.unit_amount * 0.85));
      }
    }
    sessionMeta = Object.assign({}, sessionMeta, { promo_code: promo, promo_percent_off: "15" });
  }

  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    res.status(500).json({ error: "Checkout is not configured yet." });
    return;
  }
  try {
    const stripe = new Stripe(key);
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      success_url: origin + "/?paid=1",
      cancel_url: origin + "/?cancelled=1",
      shipping_address_collection: { allowed_countries: ["US"] },
      shipping_options: [
        { shipping_rate_data: { type: "fixed_amount", fixed_amount: { amount: subtotalCents < 2000 ? 599 : subtotalCents < 3000 ? 699 : subtotalCents < 6000 ? 999 : 1500, currency: "usd" }, display_name: "Standard Shipping (after 1-2 business day turnaround)", delivery_estimate: { minimum: { unit: "business_day", value: 4 }, maximum: { unit: "business_day", value: 8 } } } },
        { shipping_rate_data: { type: "fixed_amount", fixed_amount: { amount: subtotalCents < 10000 ? 1999 : 2999, currency: "usd" }, display_name: "Priority Shipping (after 1-2 business day turnaround)", delivery_estimate: { minimum: { unit: "business_day", value: 4 }, maximum: { unit: "business_day", value: 6 } } } },
        { shipping_rate_data: { type: "fixed_amount", fixed_amount: { amount: 3500, currency: "usd" }, display_name: "Express 3 Day (after 1-2 business day turnaround)", delivery_estimate: { minimum: { unit: "business_day", value: 4 }, maximum: { unit: "business_day", value: 5 } } } },
        { shipping_rate_data: { type: "fixed_amount", fixed_amount: { amount: 8000, currency: "usd" }, display_name: "Express Next Day (after 1-2 business day turnaround)", delivery_estimate: { minimum: { unit: "business_day", value: 2 }, maximum: { unit: "business_day", value: 3 } } } },
      ],
      metadata: sessionMeta,
      line_items: lineItems,
    });
    res.status(200).json({ url: session.url });
  } catch (err) {
    res.status(500).json({ error: "Checkout failed. Please try again." });
  }
};
