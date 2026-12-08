
import { createHash } from "node:crypto";
import { Hono, type Context } from "hono";
import { assertPublicUrl } from "../core/download.js";
import { USER_AGENT } from "../core/http.js";
import { db, getUserFromCookieHeader } from "./auth.js";
import { createRazorpayGateway, type RazorpayGateway } from "./razorpay.js";

export interface MarketplaceRouterOptions {
  fetchImpl?: typeof fetch;
  downloadTimeoutMs?: number;
  /** Optional Razorpay gateway override (used in tests or explicit config). Null disables it. */
  razorpayGateway?: RazorpayGateway | null;
}

const DEFAULT_MARKETPLACE_DOWNLOAD_TIMEOUT_MS = Number(
  process.env.MARKETPLACE_DOWNLOAD_TIMEOUT_MS ?? 20_000,
);
const MAX_ASSET_REDIRECTS = 5;
const MIN_RAZORPAY_PAISE = 100;

db.exec(`
  CREATE TABLE IF NOT EXISTS marketplace_listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seller_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    category TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    thumbnail_url TEXT,
    asset_url TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active'
      CHECK (status IN ('active', 'draft', 'archived')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS marketplace_listings_status
  ON marketplace_listings(status);

  CREATE INDEX IF NOT EXISTS marketplace_listings_seller
  ON marketplace_listings(seller_id);
`);

// Backward-compatible migration: allow 'archived' status for soft-deleting purchased listings.
const listingsSchema = db
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'marketplace_listings'")
  .get() as { sql: string } | undefined;

if (listingsSchema && !listingsSchema.sql.includes("'archived'")) {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(`
      CREATE TABLE marketplace_listings_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        seller_id INTEGER NOT NULL REFERENCES users(id),
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
        thumbnail_url TEXT,
        asset_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active'
          CHECK (status IN ('active', 'draft', 'archived')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      INSERT INTO marketplace_listings_new
        (id, seller_id, title, description, category, price_cents, thumbnail_url, asset_url, status, created_at, updated_at)
      SELECT id, seller_id, title, description, category, price_cents, thumbnail_url, asset_url, status, created_at, updated_at
      FROM marketplace_listings;

      DROP TABLE marketplace_listings;
      ALTER TABLE marketplace_listings_new RENAME TO marketplace_listings;

      CREATE INDEX IF NOT EXISTS marketplace_listings_status
      ON marketplace_listings(status);

      CREATE INDEX IF NOT EXISTS marketplace_listings_seller
      ON marketplace_listings(seller_id);
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS marketplace_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL REFERENCES marketplace_listings(id),
    buyer_id INTEGER NOT NULL REFERENCES users(id),
    seller_id INTEGER NOT NULL REFERENCES users(id),
    amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
    currency TEXT NOT NULL DEFAULT 'INR' CHECK (currency = 'INR'),
    payment_provider TEXT NOT NULL CHECK (payment_provider IN ('razorpay', 'free')),
    razorpay_order_id TEXT UNIQUE,
    idempotency_key TEXT,
    status TEXT NOT NULL DEFAULT 'created'
      CHECK (status IN ('created', 'paid', 'failed', 'refunded')),
    failure_reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS marketplace_orders_buyer
  ON marketplace_orders(buyer_id);

  CREATE INDEX IF NOT EXISTS marketplace_orders_listing
  ON marketplace_orders(listing_id);

  CREATE INDEX IF NOT EXISTS marketplace_orders_status
  ON marketplace_orders(status);

  CREATE UNIQUE INDEX IF NOT EXISTS marketplace_orders_idempotency
  ON marketplace_orders(buyer_id, listing_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS marketplace_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
    razorpay_order_id TEXT NOT NULL,
    razorpay_payment_id TEXT NOT NULL UNIQUE,
    amount_paise INTEGER NOT NULL CHECK (amount_paise >= 0),
    currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL CHECK (status IN ('created', 'authorized', 'captured', 'failed', 'refunded')),
    method TEXT,
    signature_verified INTEGER NOT NULL DEFAULT 0 CHECK (signature_verified IN (0, 1)),
    error_code TEXT,
    error_description TEXT,
    raw_status TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS marketplace_payments_order
  ON marketplace_payments(order_id);

  CREATE INDEX IF NOT EXISTS marketplace_payments_rzp_order
  ON marketplace_payments(razorpay_order_id);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS webhook_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    razorpay_order_id TEXT,
    razorpay_payment_id TEXT,
    signature_valid INTEGER NOT NULL CHECK (signature_valid IN (0, 1)),
    payload_json TEXT NOT NULL,
    processed_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS webhook_events_type
  ON webhook_events(event_type);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS marketplace_purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL REFERENCES marketplace_listings(id),
    buyer_id INTEGER NOT NULL REFERENCES users(id),
    seller_id INTEGER NOT NULL REFERENCES users(id),
    amount_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'INR',
    status TEXT NOT NULL DEFAULT 'completed'
      CHECK (status IN ('completed', 'refunded')),
    payment_provider TEXT NOT NULL DEFAULT 'simulated'
      CHECK (payment_provider IN ('simulated', 'razorpay', 'free')),
    order_id INTEGER REFERENCES marketplace_orders(id),
    payment_id TEXT,
    created_at INTEGER NOT NULL
  );
`);

// Backward-compatible migration for existing marketplace_purchases tables:
// - adds currency, payment_provider, order_id, payment_id (preserving existing simulated rows)
// - replaces table-level UNIQUE(listing_id, buyer_id) with partial unique index on completed status
const purchaseCols = db
  .prepare("PRAGMA table_info(marketplace_purchases)")
  .all() as Array<{ name: string }>;
const hasPaymentProvider = purchaseCols.some((c) => c.name === "payment_provider");

if (purchaseCols.length > 0 && !hasPaymentProvider) {
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(`
      CREATE TABLE marketplace_purchases_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        listing_id INTEGER NOT NULL REFERENCES marketplace_listings(id),
        buyer_id INTEGER NOT NULL REFERENCES users(id),
        seller_id INTEGER NOT NULL REFERENCES users(id),
        amount_cents INTEGER NOT NULL,
        currency TEXT NOT NULL DEFAULT 'INR',
        status TEXT NOT NULL DEFAULT 'completed'
          CHECK (status IN ('completed', 'refunded')),
        payment_provider TEXT NOT NULL DEFAULT 'simulated'
          CHECK (payment_provider IN ('simulated', 'razorpay', 'free')),
        order_id INTEGER REFERENCES marketplace_orders(id),
        payment_id TEXT,
        created_at INTEGER NOT NULL
      );

      INSERT INTO marketplace_purchases_new
        (id, listing_id, buyer_id, seller_id, amount_cents, currency, status, payment_provider, created_at)
      SELECT id, listing_id, buyer_id, seller_id, amount_cents, 'INR', status, 'simulated', created_at
      FROM marketplace_purchases;

      DROP TABLE marketplace_purchases;
      ALTER TABLE marketplace_purchases_new RENAME TO marketplace_purchases;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

db.exec(`
  CREATE INDEX IF NOT EXISTS marketplace_purchases_buyer
  ON marketplace_purchases(buyer_id);

  CREATE INDEX IF NOT EXISTS marketplace_purchases_seller
  ON marketplace_purchases(seller_id);

  CREATE UNIQUE INDEX IF NOT EXISTS marketplace_purchases_completed_entitlement
  ON marketplace_purchases(listing_id, buyer_id)
  WHERE status = 'completed';

  CREATE UNIQUE INDEX IF NOT EXISTS marketplace_purchases_order_unique
  ON marketplace_purchases(order_id)
  WHERE order_id IS NOT NULL;

  CREATE UNIQUE INDEX IF NOT EXISTS marketplace_purchases_payment_unique
  ON marketplace_purchases(payment_id)
  WHERE payment_id IS NOT NULL;
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS marketplace_downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id INTEGER NOT NULL REFERENCES marketplace_purchases(id) ON DELETE CASCADE,
    listing_id INTEGER NOT NULL REFERENCES marketplace_listings(id),
    buyer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS marketplace_downloads_buyer
  ON marketplace_downloads(buyer_id);

  CREATE INDEX IF NOT EXISTS marketplace_downloads_purchase
  ON marketplace_downloads(purchase_id);

  CREATE INDEX IF NOT EXISTS marketplace_downloads_listing
  ON marketplace_downloads(listing_id);

  CREATE INDEX IF NOT EXISTS marketplace_downloads_created_at
  ON marketplace_downloads(created_at);
`);

function currentUser(c: Context) {
  return getUserFromCookieHeader(c.req.header("cookie"));
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function validPublicUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  try {
    const parsed = assertPublicUrl(trimmed);
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost")) return false;
    if (host === "::" || host === "0:0:0:0:0:0:0:0" || host === "0:0:0:0:0:0:0:1") return false;

    // Catch IPv4-mapped IPv6 addresses (Node normalizes ::ffff:127.0.0.1 -> ::ffff:7f00:1).
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1]!, 16);
      const lo = Number.parseInt(mappedHex[2]!, 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      assertPublicUrl(`${parsed.protocol}//${ipv4}`);
    } else if (host.startsWith("::ffff:")) {
      assertPublicUrl(`${parsed.protocol}//${host.slice("::ffff:".length)}`);
    }

    return true;
  } catch {
    return false;
  }
}

function buildDownloadFilename(title: string, finalUrl: string): string {
  const safeBase =
    title
      .trim()
      .replace(/[^\w.-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "modelverse-asset";

  let ext = "";
  try {
    const pathname = new URL(finalUrl).pathname;
    const match = /(\.[a-z0-9]{1,8})$/i.exec(pathname);
    if (match) ext = match[1]!.toLowerCase();
  } catch {
    ext = "";
  }

  if (ext && !safeBase.toLowerCase().endsWith(ext)) {
    return `${safeBase}${ext}`;
  }
  return safeBase;
}

const UNSAFE_INLINE_MIME = /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/javascript|application\/javascript)\b/i;

function sanitizeDownloadContentType(rawContentType: string | null): string {
  if (!rawContentType) return "application/octet-stream";
  const mediaType = rawContentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!mediaType || !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mediaType)) {
    return "application/octet-stream";
  }
  if (UNSAFE_INLINE_MIME.test(mediaType)) {
    return "application/octet-stream";
  }
  return mediaType;
}

type AssetFetchResult =
  | {
      ok: true;
      body: ReadableStream<Uint8Array>;
      headers: Record<string, string>;
      finalUrl: string;
    }
  | {
      ok: false;
      status: 403 | 404 | 502 | 504;
      error: string;
    };

async function safeFetchPublicAsset(
  initialUrl: string,
  title: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<AssetFetchResult> {
  if (!validPublicUrl(initialUrl)) {
    return { ok: false, status: 403, error: "Asset URL is not allowed for download." };
  }

  let currentUrl = initialUrl.trim();
  const signal = AbortSignal.timeout(timeoutMs);

  try {
    for (let redirects = 0; redirects <= MAX_ASSET_REDIRECTS; redirects++) {
      const upstream = await fetchImpl(currentUrl, {
        method: "GET",
        redirect: "manual",
        signal,
        headers: {
          "user-agent": USER_AGENT,
          accept: "*/*",
        },
      });

      if (upstream.status >= 300 && upstream.status < 400) {
        await upstream.body?.cancel().catch(() => undefined);
        if (redirects >= MAX_ASSET_REDIRECTS) {
          return { ok: false, status: 502, error: "Too many redirects from asset host." };
        }
        const location = upstream.headers.get("location");
        if (!location) {
          return { ok: false, status: 502, error: "Asset host returned an invalid redirect." };
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          return { ok: false, status: 502, error: "Asset host returned a malformed redirect URL." };
        }
        if (!validPublicUrl(nextUrl)) {
          return { ok: false, status: 403, error: "Blocked unsafe asset redirect destination." };
        }
        currentUrl = nextUrl;
        continue;
      }

      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => undefined);
        if (upstream.status === 404 || upstream.status === 410) {
          return { ok: false, status: 404, error: "Purchased asset file is unavailable on upstream storage." };
        }
        return { ok: false, status: 502, error: `Asset host returned HTTP ${upstream.status}.` };
      }

      if (!upstream.body) {
        return { ok: false, status: 502, error: "Asset host returned an empty response." };
      }

      const filename = buildDownloadFilename(title, currentUrl);
      const headers: Record<string, string> = {
        "content-type": sanitizeDownloadContentType(upstream.headers.get("content-type")),
        "content-disposition": `attachment; filename="${filename}"`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      };

      const contentLength = upstream.headers.get("content-length")?.trim();
      if (contentLength && /^\d+$/.test(contentLength)) {
        headers["content-length"] = contentLength;
      }

      return {
        ok: true,
        body: upstream.body,
        headers,
        finalUrl: currentUrl,
      };
    }

    return { ok: false, status: 502, error: "Too many redirects from asset host." };
  } catch (error) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
      return { ok: false, status: 504, error: "Asset download timed out." };
    }
    return { ok: false, status: 502, error: "Failed to download asset from upstream storage." };
  }
}

function archiveOrDeleteListing(id: number): { archived: boolean } {
  const purchases = db
    .prepare("SELECT COUNT(*) AS count FROM marketplace_purchases WHERE listing_id = ?")
    .get(id) as { count: number };

  if (purchases.count > 0) {
    db.prepare(`
      UPDATE marketplace_listings
      SET status = 'archived', updated_at = ?
      WHERE id = ?
    `).run(Math.floor(Date.now() / 1000), id);
    return { archived: true };
  }

  db.prepare("DELETE FROM marketplace_listings WHERE id = ?").run(id);
  return { archived: false };
}

export function createMarketplaceRouter(opts: MarketplaceRouterOptions = {}): Hono {
  const router = new Hono();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const downloadTimeoutMs = opts.downloadTimeoutMs ?? DEFAULT_MARKETPLACE_DOWNLOAD_TIMEOUT_MS;
  const getGateway = (): RazorpayGateway | null =>
    opts.razorpayGateway !== undefined ? opts.razorpayGateway : createRazorpayGateway();

  function applyRazorpayOrderFulfillment(params: {
    order: {
      id: number;
      listing_id: number;
      buyer_id: number;
      seller_id: number;
      amount_paise: number;
      currency: string;
      razorpay_order_id: string;
    };
    razorpayPaymentId: string;
    paymentAmount: number;
    paymentCurrency: string;
    method?: string;
    signatureVerified: boolean;
  }): { purchaseId: number; alreadyGranted: boolean } {
    const now = Math.floor(Date.now() / 1000);
    const { order, razorpayPaymentId } = params;

    db.prepare(`
      INSERT INTO marketplace_payments
        (order_id, razorpay_order_id, razorpay_payment_id, amount_paise, currency,
         status, method, signature_verified, raw_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'captured', ?, ?, 'captured', ?, ?)
      ON CONFLICT(razorpay_payment_id) DO UPDATE SET
        status = 'captured',
        method = COALESCE(excluded.method, marketplace_payments.method),
        signature_verified = CASE
          WHEN marketplace_payments.signature_verified = 1 OR excluded.signature_verified = 1 THEN 1
          ELSE 0
        END,
        raw_status = 'captured',
        updated_at = excluded.updated_at
    `).run(
      order.id,
      order.razorpay_order_id,
      razorpayPaymentId,
      params.paymentAmount,
      params.paymentCurrency,
      params.method ?? null,
      params.signatureVerified ? 1 : 0,
      now,
      now,
    );

    db.prepare(`
      UPDATE marketplace_orders
      SET status = 'paid', failure_reason = NULL, updated_at = ?
      WHERE id = ? AND status != 'refunded'
    `).run(now, order.id);

    const existingForOrder = db.prepare(`
      SELECT id FROM marketplace_purchases
      WHERE order_id = ? OR payment_id = ?
      LIMIT 1
    `).get(order.id, razorpayPaymentId) as { id: number } | undefined;

    if (existingForOrder) {
      return { purchaseId: existingForOrder.id, alreadyGranted: true };
    }

    const existingCompleted = db.prepare(`
      SELECT id FROM marketplace_purchases
      WHERE listing_id = ? AND buyer_id = ? AND status = 'completed'
      LIMIT 1
    `).get(order.listing_id, order.buyer_id) as { id: number } | undefined;

    if (existingCompleted) {
      return { purchaseId: existingCompleted.id, alreadyGranted: true };
    }

    const inserted = db.prepare(`
      INSERT INTO marketplace_purchases
        (listing_id, buyer_id, seller_id, amount_cents, currency, status, payment_provider, order_id, payment_id, created_at)
      VALUES (?, ?, ?, ?, ?, 'completed', 'razorpay', ?, ?, ?)
    `).run(
      order.listing_id,
      order.buyer_id,
      order.seller_id,
      order.amount_paise,
      order.currency,
      order.id,
      razorpayPaymentId,
      now,
    );

    return { purchaseId: Number(inserted.lastInsertRowid), alreadyGranted: false };
  }

  function fulfillRazorpayOrder(params: {
    order: {
      id: number;
      listing_id: number;
      buyer_id: number;
      seller_id: number;
      amount_paise: number;
      currency: string;
      razorpay_order_id: string;
    };
    razorpayPaymentId: string;
    paymentAmount: number;
    paymentCurrency: string;
    method?: string;
    signatureVerified: boolean;
  }): { purchaseId: number; alreadyGranted: boolean } {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = applyRazorpayOrderFulfillment(params);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

// Public marketplace browsing and search.
router.get("/listings", (c) => {
  const search = c.req.query("q")?.trim() ?? "";
  const escapedSearch = `%${escapeLike(search)}%`;
  const category = c.req.query("category")?.trim() ?? "";

  const listings = db.prepare(`
    SELECT l.id, l.seller_id, l.title, l.description, l.category,
      l.price_cents, l.thumbnail_url, 
      l.created_at, u.email AS seller_email
    FROM marketplace_listings l
    JOIN users u ON u.id = l.seller_id
    WHERE l.status = 'active'
      AND (? = '' OR l.title LIKE ? ESCAPE '\\' OR l.description LIKE ? ESCAPE '\\')
      AND (? = '' OR l.category = ?)
    ORDER BY l.created_at DESC
    LIMIT 100
  `).all(
    search, escapedSearch, escapedSearch,
    category, category
  );

  return c.json({ listings });
});

// Get one public listing.
router.get("/listings/:id", (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  const listing = db.prepare(`
    SELECT l.id, l.seller_id, l.title, l.description, l.category,
      l.price_cents, l.thumbnail_url, 
      l.created_at, u.email AS seller_email
    FROM marketplace_listings l
    JOIN users u ON u.id = l.seller_id
    WHERE l.id = ? AND l.status = 'active'
  `).get(id);

  if (!listing) return c.json({ error: "Listing not found" }, 404);
  return c.json({ listing });
});

// Seller's own listings.
router.get("/my-listings", (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);
  if (user.role !== "seller" && user.role !== "admin") {
    return c.json({ error: "Seller account required" }, 403);
  }

  const listings = db.prepare(`
    SELECT * FROM marketplace_listings
    WHERE seller_id = ?
    ORDER BY created_at DESC
  `).all(user.id);

  return c.json({ listings });
});

// Create a listing.
router.post("/listings", async (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);
  if (user.role !== "seller" && user.role !== "admin") {
    return c.json({ error: "Approved seller account required" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await c.req.json() as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const { title, description, category, price_cents, thumbnail_url, asset_url } = body;
  const status = body.status === undefined ? "active" : body.status;

  if (status !== "active" && status !== "draft") {
    return c.json({ error: "Listing status must be 'active' or 'draft'" }, 400);
  }

  const trimmedAssetUrl = typeof asset_url === "string" ? asset_url.trim() : asset_url;
  const trimmedThumbUrl =
    typeof thumbnail_url === "string" ? thumbnail_url.trim() : thumbnail_url;

  if (
    typeof title !== "string" || !title.trim() || title.length > 120 ||
    typeof description !== "string" || !description.trim() || description.length > 5000 ||
    typeof category !== "string" || !category.trim() || category.length > 60 ||
    !Number.isSafeInteger(price_cents) || (price_cents as number) < 0 ||
    !validPublicUrl(trimmedAssetUrl) ||
    (trimmedThumbUrl != null && trimmedThumbUrl !== "" && !validPublicUrl(trimmedThumbUrl))
  ) {
    return c.json({ error: "Please provide valid listing details and public URLs" }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  const result = db.prepare(`
    INSERT INTO marketplace_listings
      (seller_id, title, description, category, price_cents,
       thumbnail_url, asset_url, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    user.id, title.trim(), description.trim(), category.trim(),
    price_cents as number,
    typeof trimmedThumbUrl === "string" && trimmedThumbUrl ? trimmedThumbUrl : null,
    trimmedAssetUrl, status, now, now
  );

  return c.json({ success: true, id: Number(result.lastInsertRowid), status }, 201);
});

// Update a seller's own listing.
router.patch("/listings/:id", async (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);
  if (user.role !== "seller" && user.role !== "admin") {
    return c.json({ error: "Seller account required" }, 403);
  }

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  const existing = db.prepare(
    "SELECT * FROM marketplace_listings WHERE id = ?"
  ).get(id) as Record<string, unknown> | undefined;

  if (!existing) return c.json({ error: "Listing not found" }, 404);
  if (existing.seller_id !== user.id && user.role !== "admin") {
    return c.json({ error: "You cannot edit this listing" }, 403);
  }
  if (existing.status === "archived") {
    return c.json({ error: "Archived listings cannot be edited" }, 409);
  }

  let body: Record<string, unknown>;
  try {
    body = await c.req.json() as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const title = body.title ?? existing.title;
  const description = body.description ?? existing.description;
  const category = body.category ?? existing.category;
  const price = body.price_cents ?? existing.price_cents;
  const rawAssetUrl = body.asset_url ?? existing.asset_url;
  const rawThumbnail = body.thumbnail_url === undefined
    ? existing.thumbnail_url
    : body.thumbnail_url;
  const status = body.status === undefined ? existing.status : body.status;

  if (status !== "active" && status !== "draft") {
    return c.json({ error: "Listing status must be 'active' or 'draft'" }, 400);
  }

  const assetUrl = typeof rawAssetUrl === "string" ? rawAssetUrl.trim() : rawAssetUrl;
  const thumbnail = typeof rawThumbnail === "string" ? rawThumbnail.trim() : rawThumbnail;

  if (
    typeof title !== "string" || !title.trim() || title.length > 120 ||
    typeof description !== "string" || !description.trim() || description.length > 5000 ||
    typeof category !== "string" || !category.trim() || category.length > 60 ||
    !Number.isSafeInteger(price) || (price as number) < 0 ||
    !validPublicUrl(assetUrl) ||
    (thumbnail != null && thumbnail !== "" && !validPublicUrl(thumbnail))
  ) {
    return c.json({ error: "Invalid listing details or URL" }, 400);
  }

  db.prepare(`
    UPDATE marketplace_listings
    SET title = ?, description = ?, category = ?, price_cents = ?,
        asset_url = ?, thumbnail_url = ?, status = ?, updated_at = ?
    WHERE id = ?
  `).run(
    title.trim(), description.trim(), category.trim(), price as number,
    assetUrl,
    typeof thumbnail === "string" && thumbnail ? thumbnail : null,
    status,
    Math.floor(Date.now() / 1000), id
  );

  return c.json({ success: true, status });
});

// Delete (or archive if purchased) a seller's own listing.
router.delete("/listings/:id", (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);
  if (user.role !== "seller" && user.role !== "admin") {
    return c.json({ error: "Seller account required" }, 403);
  }

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  const existing = db.prepare(
    "SELECT seller_id FROM marketplace_listings WHERE id = ?"
  ).get(id) as { seller_id: number } | undefined;

  if (!existing) return c.json({ error: "Listing not found" }, 404);
  if (existing.seller_id !== user.id && user.role !== "admin") {
    return c.json({ error: "You cannot delete this listing" }, 403);
  }

  const outcome = archiveOrDeleteListing(id);
  return c.json({
    success: true,
    archived: outcome.archived,
    message: outcome.archived
      ? "Listing archived because it has existing purchases."
      : "Listing deleted.",
  });
});


// Simulated checkout (dev/demo only; disabled in production).
router.post("/checkout/:id", (c) => {
  if (process.env.NODE_ENV === "production") {
    return c.json({ error: "Simulated demo checkout is disabled in production. Use Razorpay checkout." }, 403);
  }

  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  const listing = db.prepare(`
    SELECT id, seller_id, price_cents
    FROM marketplace_listings
    WHERE id = ? AND status = 'active'
  `).get(id) as {
    id: number;
    seller_id: number;
    price_cents: number;
  } | undefined;

  if (!listing) return c.json({ error: "Listing not found" }, 404);

  if (listing.seller_id === user.id) {
    return c.json({ error: "You cannot purchase your own listing" }, 403);
  }

  try {
    const result = db.prepare(`
      INSERT INTO marketplace_purchases
        (listing_id, buyer_id, seller_id, amount_cents, currency, status, payment_provider, created_at)
      VALUES (?, ?, ?, ?, 'INR', 'completed', 'simulated', ?)
    `).run(
      listing.id,
      user.id,
      listing.seller_id,
      listing.price_cents,
      Math.floor(Date.now() / 1000)
    );

    return c.json({
      success: true,
      simulated: true,
      purchase_id: Number(result.lastInsertRowid),
      message: "Demo purchase recorded successfully. No payment was collected."
    }, 201);
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) {
      return c.json({ error: "You have already purchased this listing" }, 409);
    }
    throw error;
  }
});

// Claim a free (0 INR) marketplace listing without Razorpay.
router.post("/listings/:id/claim", (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  const listing = db.prepare(`
    SELECT id, seller_id, price_cents, title
    FROM marketplace_listings
    WHERE id = ? AND status = 'active'
  `).get(id) as {
    id: number;
    seller_id: number;
    price_cents: number;
    title: string;
  } | undefined;

  if (!listing) return c.json({ error: "Listing not found" }, 404);
  if (listing.seller_id === user.id) {
    return c.json({ error: "You cannot claim your own listing" }, 403);
  }
  if (listing.price_cents !== 0) {
    return c.json({ error: "Paid listings must be purchased via Razorpay checkout" }, 400);
  }

  const alreadyOwned = db.prepare(`
    SELECT id FROM marketplace_purchases
    WHERE listing_id = ? AND buyer_id = ? AND status = 'completed'
  `).get(listing.id, user.id);
  if (alreadyOwned) {
    return c.json({ error: "You already own this listing" }, 409);
  }

  const now = Math.floor(Date.now() / 1000);
  db.exec("BEGIN IMMEDIATE");
  try {
    const orderRes = db.prepare(`
      INSERT INTO marketplace_orders
        (listing_id, buyer_id, seller_id, amount_paise, currency, payment_provider, status, created_at, updated_at)
      VALUES (?, ?, ?, 0, 'INR', 'free', 'paid', ?, ?)
    `).run(listing.id, user.id, listing.seller_id, now, now);

    const orderId = Number(orderRes.lastInsertRowid);
    const purchaseRes = db.prepare(`
      INSERT INTO marketplace_purchases
        (listing_id, buyer_id, seller_id, amount_cents, currency, status, payment_provider, order_id, created_at)
      VALUES (?, ?, ?, 0, 'INR', 'completed', 'free', ?, ?)
    `).run(listing.id, user.id, listing.seller_id, orderId, now);

    db.exec("COMMIT");
    return c.json({
      success: true,
      free: true,
      purchase_id: Number(purchaseRes.lastInsertRowid),
      order_id: orderId,
    }, 201);
  } catch (error) {
    db.exec("ROLLBACK");
    if (String(error).includes("UNIQUE constraint failed")) {
      return c.json({ error: "You already own this listing" }, 409);
    }
    throw error;
  }
});

// Create a server-side Razorpay order using authoritative SQLite price & seller ID.
router.post("/orders", async (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const listingId = Number(body.listing_id);
  if (!Number.isSafeInteger(listingId) || listingId < 1) {
    return c.json({ error: "Valid listing_id is required" }, 400);
  }

  const rawKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim() : "";
  const idempotencyKey = rawKey ? rawKey.slice(0, 100) : null;

  const listing = db.prepare(`
    SELECT id, seller_id, title, price_cents
    FROM marketplace_listings
    WHERE id = ? AND status = 'active'
  `).get(listingId) as {
    id: number;
    seller_id: number;
    title: string;
    price_cents: number;
  } | undefined;

  if (!listing) return c.json({ error: "Listing not found or unavailable" }, 404);
  if (listing.seller_id === user.id) {
    return c.json({ error: "You cannot purchase your own listing" }, 403);
  }

  const owned = db.prepare(`
    SELECT id FROM marketplace_purchases
    WHERE listing_id = ? AND buyer_id = ? AND status = 'completed'
  `).get(listing.id, user.id);
  if (owned) {
    return c.json({ error: "You have already purchased this listing" }, 409);
  }

  if (listing.price_cents === 0) {
    return c.json({
      error: "Free listings should be claimed via the free claim endpoint.",
      free: true,
    }, 400);
  }

  if (listing.price_cents < MIN_RAZORPAY_PAISE) {
    return c.json({
      error: "Paid listings must cost at least ₹1.00 (100 paise) for Razorpay checkout.",
    }, 400);
  }

  const gateway = getGateway();
  if (!gateway || !gateway.isConfigured()) {
    return c.json({
      error: "Razorpay payment gateway is not configured on this server.",
      configured: false,
    }, 503);
  }

  // Idempotent order lookup when client retries with the same key.
  if (idempotencyKey) {
    const existingOrder = db.prepare(`
      SELECT id, razorpay_order_id, amount_paise, currency, status
      FROM marketplace_orders
      WHERE buyer_id = ? AND listing_id = ? AND idempotency_key = ?
    `).get(user.id, listing.id, idempotencyKey) as {
      id: number;
      razorpay_order_id: string | null;
      amount_paise: number;
      currency: string;
      status: string;
    } | undefined;

    if (existingOrder) {
      if (existingOrder.status === "paid") {
        return c.json({ error: "This order has already been paid" }, 409);
      }
      if (
        existingOrder.status === "created" &&
        existingOrder.razorpay_order_id &&
        existingOrder.amount_paise === listing.price_cents
      ) {
        return c.json({
          order_id: existingOrder.id,
          razorpay_order_id: existingOrder.razorpay_order_id,
          key_id: gateway.keyId,
          amount_paise: existingOrder.amount_paise,
          currency: existingOrder.currency,
          listing: { id: listing.id, title: listing.title },
          prefill: { email: user.email },
          idempotent: true,
        }, 200);
      }
    }
  }

  const now = Math.floor(Date.now() / 1000);
  const receipt = `mv_l${listing.id}_u${user.id}_${now}`.slice(0, 40);

  let rzpOrder;
  try {
    rzpOrder = await gateway.createOrder({
      amount: listing.price_cents,
      currency: "INR",
      receipt,
      notes: {
        listing_id: String(listing.id),
        buyer_id: String(user.id),
        seller_id: String(listing.seller_id),
      },
    });
  } catch (error) {
    console.error("Razorpay order creation failed:", error);
    return c.json({ error: "Unable to create payment order with Razorpay. Please try again." }, 502);
  }

  if (
    !rzpOrder?.id ||
    rzpOrder.amount !== listing.price_cents ||
    String(rzpOrder.currency).toUpperCase() !== "INR"
  ) {
    return c.json({ error: "Razorpay returned mismatched order parameters." }, 502);
  }

  const insertOrder = db.prepare(`
    INSERT INTO marketplace_orders
      (listing_id, buyer_id, seller_id, amount_paise, currency, payment_provider,
       razorpay_order_id, idempotency_key, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'INR', 'razorpay', ?, ?, 'created', ?, ?)
  `).run(
    listing.id,
    user.id,
    listing.seller_id,
    listing.price_cents,
    rzpOrder.id,
    idempotencyKey,
    now,
    now,
  );

  return c.json({
    order_id: Number(insertOrder.lastInsertRowid),
    razorpay_order_id: rzpOrder.id,
    key_id: gateway.keyId,
    amount_paise: listing.price_cents,
    currency: "INR",
    listing: { id: listing.id, title: listing.title },
    prefill: { email: user.email },
  }, 201);
});

// Verify Razorpay checkout signature + fetch payment & order status from Razorpay API before granting access.
router.post("/payments/verify", async (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  const gateway = getGateway();
  if (!gateway || !gateway.isConfigured()) {
    return c.json({ error: "Razorpay payment gateway is not configured." }, 503);
  }

  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const razorpayOrderId =
    typeof body.razorpay_order_id === "string" ? body.razorpay_order_id.trim() : "";
  const razorpayPaymentId =
    typeof body.razorpay_payment_id === "string" ? body.razorpay_payment_id.trim() : "";
  const razorpaySignature =
    typeof body.razorpay_signature === "string" ? body.razorpay_signature.trim() : "";

  if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
    return c.json({ error: "Missing Razorpay payment verification parameters" }, 400);
  }

  const order = db.prepare(`
    SELECT id, listing_id, buyer_id, seller_id, amount_paise, currency, razorpay_order_id, status
    FROM marketplace_orders
    WHERE razorpay_order_id = ?
  `).get(razorpayOrderId) as {
    id: number;
    listing_id: number;
    buyer_id: number;
    seller_id: number;
    amount_paise: number;
    currency: string;
    razorpay_order_id: string;
    status: string;
  } | undefined;

  if (!order) {
    return c.json({ error: "Order not found" }, 404);
  }

  if (order.buyer_id !== user.id) {
    return c.json({ error: "You are not authorized to verify this order" }, 403);
  }

  if (!gateway.verifyCheckoutSignature(order.razorpay_order_id, razorpayPaymentId, razorpaySignature)) {
    return c.json({ error: "Invalid payment signature. Purchase was not verified." }, 400);
  }

  // Idempotent return if this payment/order was already fulfilled (e.g. via webhook or retry).
  const alreadyFulfilled = db.prepare(`
    SELECT id, status FROM marketplace_purchases
    WHERE order_id = ? OR payment_id = ?
    LIMIT 1
  `).get(order.id, razorpayPaymentId) as { id: number; status: string } | undefined;

  if (alreadyFulfilled) {
    if (alreadyFulfilled.status !== "completed") {
      return c.json({ error: "This order has been refunded and cannot be verified again." }, 409);
    }
    return c.json({
      success: true,
      already_verified: true,
      purchase_id: alreadyFulfilled.id,
      order_id: order.id,
    });
  }

  if (order.status === "refunded") {
    return c.json({ error: "Order has been refunded." }, 409);
  }

  // Prevent replay of an already-used payment_id or buying a listing twice.
  const duplicateOwnership = db.prepare(`
    SELECT id FROM marketplace_purchases
    WHERE listing_id = ? AND buyer_id = ? AND status = 'completed'
  `).get(order.listing_id, user.id);
  if (duplicateOwnership) {
    return c.json({ error: "You already own this asset." }, 409);
  }

  let rzpPayment;
  let rzpOrder;
  try {
    [rzpPayment, rzpOrder] = await Promise.all([
      gateway.fetchPayment(razorpayPaymentId),
      gateway.fetchOrder(order.razorpay_order_id),
    ]);
  } catch (error) {
    console.error("Razorpay server verification lookup failed:", error);
    return c.json({ error: "Could not confirm payment status with Razorpay. Please retry." }, 502);
  }

  if (rzpPayment.order_id !== order.razorpay_order_id) {
    return c.json({ error: "Payment does not belong to the expected order." }, 400);
  }

  if (
    rzpPayment.amount !== order.amount_paise ||
    String(rzpPayment.currency).toUpperCase() !== order.currency ||
    rzpOrder.amount !== order.amount_paise ||
    String(rzpOrder.currency).toUpperCase() !== order.currency
  ) {
    return c.json({ error: "Payment amount or currency mismatch." }, 400);
  }

  const now = Math.floor(Date.now() / 1000);
  if (rzpPayment.status !== "captured" || rzpOrder.status !== "paid") {
    if (rzpPayment.status === "failed") {
      db.prepare(`
        UPDATE marketplace_orders
        SET status = 'failed', failure_reason = ?, updated_at = ?
        WHERE id = ? AND status = 'created'
      `).run(rzpPayment.error_description ?? "Payment failed", now, order.id);
    }
    return c.json({
      error: `Payment is not captured yet (payment: ${rzpPayment.status}, order: ${rzpOrder.status}).`,
    }, 402);
  }

  const fulfillment = fulfillRazorpayOrder({
    order,
    razorpayPaymentId: rzpPayment.id,
    paymentAmount: rzpPayment.amount,
    paymentCurrency: String(rzpPayment.currency).toUpperCase(),
    method: rzpPayment.method,
    signatureVerified: true,
  });

  return c.json({
    success: true,
    already_verified: fulfillment.alreadyGranted,
    purchase_id: fulfillment.purchaseId,
    order_id: order.id,
  });
});

// Record payment failure reported by Razorpay Checkout modal so retries create a clean attempt.
router.post("/payments/failure", async (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const razorpayOrderId =
    typeof body.razorpay_order_id === "string" ? body.razorpay_order_id.trim() : "";
  const razorpayPaymentId =
    typeof body.razorpay_payment_id === "string" ? body.razorpay_payment_id.trim() : "";
  const reason =
    typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "Payment failed";
  const code = typeof body.code === "string" ? body.code.trim().slice(0, 100) : null;

  if (!razorpayOrderId) {
    return c.json({ error: "Missing razorpay_order_id" }, 400);
  }

  const order = db.prepare(`
    SELECT id, buyer_id, amount_paise, currency, status
    FROM marketplace_orders
    WHERE razorpay_order_id = ?
  `).get(razorpayOrderId) as {
    id: number;
    buyer_id: number;
    amount_paise: number;
    currency: string;
    status: string;
  } | undefined;

  if (!order) return c.json({ error: "Order not found" }, 404);
  if (order.buyer_id !== user.id) return c.json({ error: "Unauthorized" }, 403);

  const now = Math.floor(Date.now() / 1000);
  db.prepare(`
    UPDATE marketplace_orders
    SET status = CASE WHEN status = 'created' THEN 'failed' ELSE status END,
        failure_reason = CASE WHEN status = 'created' THEN ? ELSE failure_reason END,
        updated_at = ?
    WHERE id = ?
  `).run(reason, now, order.id);

  if (razorpayPaymentId && order.status === "created") {
    db.prepare(`
      INSERT INTO marketplace_payments
        (order_id, razorpay_order_id, razorpay_payment_id, amount_paise, currency,
         status, signature_verified, error_code, error_description, raw_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'failed', 0, ?, ?, 'failed', ?, ?)
      ON CONFLICT(razorpay_payment_id) DO NOTHING
    `).run(order.id, razorpayOrderId, razorpayPaymentId, order.amount_paise, order.currency, code, reason, now, now);
  }

  return c.json({ ok: true });
});

// Razorpay webhook endpoint: validates raw-body HMAC signature and processes events idempotently.
router.post("/webhooks/razorpay", async (c) => {
  const gateway = getGateway();
  if (!gateway || !gateway.hasWebhookSecret()) {
    return c.json({ error: "Razorpay webhook secret is not configured." }, 503);
  }

  const rawBody = await c.req.text();
  const signature = c.req.header("x-razorpay-signature") ?? "";

  if (!gateway.verifyWebhookSignature(rawBody, signature)) {
    return c.json({ error: "Invalid webhook signature." }, 400);
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid webhook JSON payload." }, 400);
  }

  const eventType = typeof payload.event === "string" ? payload.event : "";
  if (!eventType) {
    return c.json({ error: "Missing webhook event type." }, 400);
  }

  const nestedPayload =
    payload.payload && typeof payload.payload === "object"
      ? (payload.payload as Record<string, unknown>)
      : {};
  const paymentEntity =
    nestedPayload.payment && typeof nestedPayload.payment === "object"
      ? ((nestedPayload.payment as Record<string, unknown>).entity as Record<string, unknown> | undefined)
      : undefined;
  const orderEntity =
    nestedPayload.order && typeof nestedPayload.order === "object"
      ? ((nestedPayload.order as Record<string, unknown>).entity as Record<string, unknown> | undefined)
      : undefined;
  const refundEntity =
    nestedPayload.refund && typeof nestedPayload.refund === "object"
      ? ((nestedPayload.refund as Record<string, unknown>).entity as Record<string, unknown> | undefined)
      : undefined;

  const rzpPaymentId =
    typeof paymentEntity?.id === "string"
      ? paymentEntity.id
      : typeof refundEntity?.payment_id === "string"
        ? refundEntity.payment_id
        : null;
  const rzpOrderId =
    typeof paymentEntity?.order_id === "string"
      ? paymentEntity.order_id
      : typeof orderEntity?.id === "string"
        ? orderEntity.id
        : null;

  const headerEventId = c.req.header("x-razorpay-event-id")?.trim();
  const bodyDigest = createHash("sha256").update(rawBody).digest("hex").slice(0, 24);
  const eventId = headerEventId || `${eventType}:${rzpPaymentId ?? rzpOrderId ?? "evt"}:${bodyDigest}`;

  if (eventType === "order.paid" && paymentEntity && orderEntity) {
    if (
      typeof paymentEntity.order_id !== "string" ||
      typeof orderEntity.id !== "string" ||
      paymentEntity.order_id !== orderEntity.id
    ) {
      return c.json({ error: "Payment order mismatch in order.paid webhook" }, 400);
    }
  }

  const now = Math.floor(Date.now() / 1000);

  db.exec("BEGIN IMMEDIATE");
  try {
    const existingEvent = db
      .prepare("SELECT id FROM webhook_events WHERE event_id = ?")
      .get(eventId);
    if (existingEvent) {
      db.exec("COMMIT");
      return c.json({ received: true, duplicate: true });
    }

    if (eventType === "payment.captured" || eventType === "order.paid") {
      const order = rzpOrderId
        ? (db.prepare(`
            SELECT id, listing_id, buyer_id, seller_id, amount_paise, currency, razorpay_order_id, status
            FROM marketplace_orders
            WHERE razorpay_order_id = ?
          `).get(rzpOrderId) as {
            id: number;
            listing_id: number;
            buyer_id: number;
            seller_id: number;
            amount_paise: number;
            currency: string;
            razorpay_order_id: string;
            status: string;
          } | undefined)
        : undefined;

      if (order) {
        if (eventType === "order.paid") {
          if (
            !orderEntity ||
            orderEntity.id !== order.razorpay_order_id ||
            Number(orderEntity.amount) !== order.amount_paise ||
            String(orderEntity.currency ?? "").toUpperCase() !== order.currency
          ) {
            db.exec("ROLLBACK");
            return c.json({ error: "Order payload mismatch in order.paid webhook" }, 400);
          }
          if (
            paymentEntity &&
            (paymentEntity.order_id !== order.razorpay_order_id ||
              Number(paymentEntity.amount) !== order.amount_paise ||
              String(paymentEntity.currency ?? "").toUpperCase() !== order.currency)
          ) {
            db.exec("ROLLBACK");
            return c.json({ error: "Payment payload mismatch in order.paid webhook" }, 400);
          }
        } else if (
          paymentEntity &&
          (paymentEntity.order_id !== order.razorpay_order_id ||
            Number(paymentEntity.amount) !== order.amount_paise ||
            String(paymentEntity.currency ?? "").toUpperCase() !== order.currency)
        ) {
          db.exec("ROLLBACK");
          return c.json({ error: "Payment payload mismatch in payment.captured webhook" }, 400);
        }

        if (rzpPaymentId) {
          const entityAmount = Number(paymentEntity?.amount ?? orderEntity?.amount ?? -1);
          const entityCurrency = String(paymentEntity?.currency ?? orderEntity?.currency ?? "").toUpperCase();
          const paymentStatusOk =
            eventType === "payment.captured"
              ? paymentEntity?.status === "captured"
              : orderEntity?.status === "paid" && (!paymentEntity || paymentEntity.status === "captured");

          if (
            paymentStatusOk &&
            entityAmount === order.amount_paise &&
            entityCurrency === order.currency &&
            order.status !== "refunded"
          ) {
            applyRazorpayOrderFulfillment({
              order,
              razorpayPaymentId: rzpPaymentId,
              paymentAmount: entityAmount,
              paymentCurrency: entityCurrency,
              method: typeof paymentEntity?.method === "string" ? paymentEntity.method : undefined,
              signatureVerified: false,
            });
          }
        }
      }
    } else if (eventType === "payment.failed" && rzpOrderId) {
      const order = db.prepare(`
        SELECT id, amount_paise, currency, status
        FROM marketplace_orders
        WHERE razorpay_order_id = ?
      `).get(rzpOrderId) as {
        id: number;
        amount_paise: number;
        currency: string;
        status: string;
      } | undefined;

      if (order && order.status === "created") {
        const errCode = typeof paymentEntity?.error_code === "string" ? paymentEntity.error_code : null;
        const errDesc =
          typeof paymentEntity?.error_description === "string"
            ? paymentEntity.error_description
            : "Payment failed";

        db.prepare(`
          UPDATE marketplace_orders
          SET status = 'failed', failure_reason = ?, updated_at = ?
          WHERE id = ? AND status = 'created'
        `).run(errDesc, now, order.id);

        if (rzpPaymentId) {
          db.prepare(`
            INSERT INTO marketplace_payments
              (order_id, razorpay_order_id, razorpay_payment_id, amount_paise, currency,
               status, signature_verified, error_code, error_description, raw_status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'failed', 0, ?, ?, 'failed', ?, ?)
            ON CONFLICT(razorpay_payment_id) DO UPDATE SET
              status = CASE WHEN marketplace_payments.status = 'captured' THEN 'captured' ELSE 'failed' END,
              error_code = COALESCE(excluded.error_code, marketplace_payments.error_code),
              error_description = COALESCE(excluded.error_description, marketplace_payments.error_description),
              updated_at = excluded.updated_at
          `).run(order.id, rzpOrderId, rzpPaymentId, order.amount_paise, order.currency, errCode, errDesc, now, now);
        }
      }
    } else if (eventType === "refund.processed" && rzpPaymentId) {
      const paymentRow = db.prepare(`
        SELECT id, order_id, razorpay_order_id, amount_paise
        FROM marketplace_payments
        WHERE razorpay_payment_id = ?
      `).get(rzpPaymentId) as {
        id: number;
        order_id: number;
        razorpay_order_id: string;
        amount_paise: number;
      } | undefined;

      if (paymentRow) {
        db.prepare(`
          UPDATE marketplace_payments
          SET status = 'refunded', raw_status = 'refunded', updated_at = ?
          WHERE id = ?
        `).run(now, paymentRow.id);

        db.prepare(`
          UPDATE marketplace_orders
          SET status = 'refunded', updated_at = ?
          WHERE id = ?
        `).run(now, paymentRow.order_id);

        db.prepare(`
          UPDATE marketplace_purchases
          SET status = 'refunded'
          WHERE payment_id = ? OR order_id = ?
        `).run(rzpPaymentId, paymentRow.order_id);
      }
    }

    db.prepare(`
      INSERT INTO webhook_events
        (event_id, event_type, razorpay_order_id, razorpay_payment_id, signature_valid, payload_json, processed_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(event_id) DO NOTHING
    `).run(eventId, eventType, rzpOrderId, rzpPaymentId, rawBody, now);

    db.exec("COMMIT");
    return c.json({ received: true });
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
});

// Buyer's purchase history (never exposes raw asset_url).
router.get("/my-purchases", (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  const rows = db.prepare(`
    SELECT p.id AS purchase_id, p.amount_cents, p.currency, p.status,
      p.payment_provider, p.order_id, p.payment_id,
      p.created_at, l.id AS listing_id, l.title,
      l.thumbnail_url, u.email AS seller_email,
      (SELECT COUNT(*) FROM marketplace_downloads d WHERE d.purchase_id = p.id) AS download_count
    FROM marketplace_purchases p
    JOIN marketplace_listings l ON l.id = p.listing_id
    JOIN users u ON u.id = p.seller_id
    WHERE p.buyer_id = ?
    ORDER BY p.created_at DESC
  `).all(user.id) as Array<{
    purchase_id: number;
    amount_cents: number;
    currency: string;
    status: string;
    payment_provider: string;
    order_id: number | null;
    payment_id: string | null;
    created_at: number;
    listing_id: number;
    title: string;
    thumbnail_url: string | null;
    seller_email: string;
    download_count: number;
  }>;

  const purchases = rows.map((row) => ({
    ...row,
    download_url:
      row.status === "completed"
        ? `/marketplace-api/purchases/${row.purchase_id}/download`
        : null,
  }));

  return c.json({ purchases });
});

// Protected marketplace download endpoint: verifies session, buyer ownership, and completed status.
router.get("/purchases/:id/download", async (c) => {
  const user = currentUser(c);
  if (!user) {
    return c.json({ error: "Login required to download purchased assets.", requiresAuth: true }, 401);
  }

  const purchaseId = Number(c.req.param("id"));
  if (!Number.isSafeInteger(purchaseId) || purchaseId < 1) {
    return c.json({ error: "Invalid purchase ID" }, 400);
  }

  const purchase = db.prepare(`
    SELECT p.id, p.buyer_id, p.seller_id, p.listing_id, p.status,
      l.title, l.asset_url
    FROM marketplace_purchases p
    JOIN marketplace_listings l ON l.id = p.listing_id
    WHERE p.id = ?
  `).get(purchaseId) as {
    id: number;
    buyer_id: number;
    seller_id: number;
    listing_id: number;
    status: string;
    title: string;
    asset_url: string;
  } | undefined;

  if (!purchase) {
    return c.json({ error: "Purchase not found" }, 404);
  }

  // Strictly enforce buyer ownership (sellers or other users cannot download by guessing purchase ID).
  if (purchase.buyer_id !== user.id) {
    return c.json({ error: "You are not authorized to download this purchase" }, 403);
  }

  if (purchase.status !== "completed") {
    return c.json({ error: "Download access is only available for completed purchases" }, 403);
  }

  const assetResult = await safeFetchPublicAsset(
    purchase.asset_url,
    purchase.title,
    fetchImpl,
    downloadTimeoutMs,
  );

  if (!assetResult.ok) {
    return c.json({ error: assetResult.error }, assetResult.status);
  }

  db.prepare(`
    INSERT INTO marketplace_downloads (purchase_id, listing_id, buyer_id, created_at)
    VALUES (?, ?, ?, ?)
  `).run(purchase.id, purchase.listing_id, user.id, Math.floor(Date.now() / 1000));

  return new Response(assetResult.body, {
    status: 200,
    headers: assetResult.headers,
  });
});

// Buyer's marketplace download history.
router.get("/my-downloads", (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);

  const downloads = db.prepare(`
    SELECT d.id, d.purchase_id, d.listing_id, d.created_at,
      l.title AS listing_title
    FROM marketplace_downloads d
    JOIN marketplace_listings l ON l.id = d.listing_id
    WHERE d.buyer_id = ?
    ORDER BY d.created_at DESC
    LIMIT 100
  `).all(user.id);

  return c.json({ downloads });
});

// Seller's sales history (separates tracked Razorpay earnings from simulated/free records).
router.get("/my-sales", (c) => {
  const user = currentUser(c);
  if (!user) return c.json({ error: "Login required" }, 401);
  if (user.role !== "seller" && user.role !== "admin") {
    return c.json({ error: "Seller account required" }, 403);
  }

  const sales = db.prepare(`
    SELECT p.id AS purchase_id, p.amount_cents, p.currency, p.status,
      p.payment_provider, p.order_id, p.payment_id,
      p.created_at, l.id AS listing_id, l.title,
      u.email AS buyer_email
    FROM marketplace_purchases p
    JOIN marketplace_listings l ON l.id = p.listing_id
    JOIN users u ON u.id = p.buyer_id
    WHERE p.seller_id = ?
    ORDER BY p.created_at DESC
  `).all(user.id) as Array<{
    purchase_id: number;
    amount_cents: number;
    currency: string;
    status: string;
    payment_provider: string;
    order_id: number | null;
    payment_id: string | null;
    created_at: number;
    listing_id: number;
    title: string;
    buyer_email: string;
  }>;

  const summary = sales.reduce(
    (acc, s) => {
      if (s.status !== "completed") return acc;
      if (s.payment_provider === "razorpay") {
        acc.razorpay_sales_count += 1;
        acc.razorpay_earnings_paise += s.amount_cents;
      } else if (s.payment_provider === "simulated") {
        acc.simulated_sales_count += 1;
        acc.simulated_earnings_paise += s.amount_cents;
      } else if (s.payment_provider === "free") {
        acc.free_claims_count += 1;
      }
      return acc;
    },
    {
      razorpay_sales_count: 0,
      razorpay_earnings_paise: 0,
      simulated_sales_count: 0,
      simulated_earnings_paise: 0,
      free_claims_count: 0,
    },
  );

  return c.json({ sales, summary });
});

// Admin: view all marketplace listings across all sellers.
router.get("/admin/listings", (c) => {
  const user = currentUser(c);
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required" }, 403);
  }

  const listings = db.prepare(`
    SELECT l.*, u.email AS seller_email
    FROM marketplace_listings l
    JOIN users u ON u.id = l.seller_id
    ORDER BY l.created_at DESC
  `).all();

  return c.json({ listings });
});

// Admin: moderate listing status (active or draft).
router.patch("/admin/listings/:id/status", async (c) => {
  const user = currentUser(c);
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required" }, 403);
  }

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  let body: Record<string, unknown>;
  try {
    body = await c.req.json() as Record<string, unknown>;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const status = body.status;
  if (status !== "active" && status !== "draft") {
    return c.json({ error: "Status must be 'active' or 'draft'" }, 400);
  }

  db.prepare(`
    UPDATE marketplace_listings
    SET status = ?, updated_at = ?
    WHERE id = ?
  `).run(status, Math.floor(Date.now() / 1000), id);

  return c.json({ success: true, status });
});

// Admin: remove/delete (or archive if purchased) any marketplace listing.
router.delete("/admin/listings/:id", (c) => {
  const user = currentUser(c);
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required" }, 403);
  }

  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id < 1) {
    return c.json({ error: "Invalid listing ID" }, 400);
  }

  const existing = db.prepare("SELECT id FROM marketplace_listings WHERE id = ?").get(id);
  if (!existing) {
    return c.json({ error: "Listing not found" }, 404);
  }

  const outcome = archiveOrDeleteListing(id);
  return c.json({
    success: true,
    archived: outcome.archived,
    message: outcome.archived
      ? "Listing archived because it has existing purchases."
      : "Listing deleted.",
  });
});

// Admin: view all platform purchases.
router.get("/admin/purchases", (c) => {
  const user = currentUser(c);
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required" }, 403);
  }

  const purchases = db.prepare(`
    SELECT p.id, p.amount_cents, p.currency, p.status,
      p.payment_provider, p.order_id, p.payment_id, p.created_at,
      l.title AS listing_title, l.id AS listing_id,
      buyer.email AS buyer_email,
      seller.email AS seller_email
    FROM marketplace_purchases p
    JOIN marketplace_listings l ON l.id = p.listing_id
    JOIN users buyer ON buyer.id = p.buyer_id
    JOIN users seller ON seller.id = p.seller_id
    ORDER BY p.created_at DESC
  `).all();

  return c.json({ purchases });
});

  return router;
}

export const marketplaceRouter = createMarketplaceRouter();

