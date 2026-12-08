import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppOptions } from "../src/api/app.js";
import { authDatabasePath, db } from "../src/api/auth.js";
import type { RazorpayGateway, RazorpayOrderRecord, RazorpayPaymentRecord } from "../src/api/razorpay.js";
import { buildCsp } from "../src/api/site.js";
import { AssetService } from "../src/core/service.js";
import { bytesHttp, fakeProvider } from "./fakes.js";

function makeApp(opts: AppOptions = {}) {
  const svc = new AssetService({ providers: [fakeProvider], http: bytesHttp() });
  return createApp(svc, opts);
}

async function registerUser(app: ReturnType<typeof makeApp>, email: string) {
  const res = await app.request("/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "TestPassword123!" }),
  });
  expect(res.status).toBe(201);
  return res.headers.get("set-cookie") ?? "";
}

function createDirectUser(email: string, role: "user" | "seller" | "admin") {
  const now = Math.floor(Date.now() / 1000);
  const insert = db
    .prepare("INSERT INTO users (email, password_hash, role, created_at) VALUES (?, 'dummyhash', ?, ?)")
    .run(email, role, now);
  const userId = Number(insert.lastInsertRowid);
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
    tokenHash,
    userId,
    now + 3600,
  );
  return {
    userId,
    cookie: `modelverse_session=${token}; Path=/; HttpOnly; SameSite=Lax`,
  };
}

describe("Phase 1 – Marketplace, Security & DB Isolation", () => {
  let app: ReturnType<typeof makeApp>;

  beforeAll(() => {
    app = makeApp({
      corsOrigins: ["https://allowed.modelverse.test"],
      authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
      checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
    });
  });

  it("uses an isolated in-memory database and never touches data/modelverse-auth.sqlite", async () => {
    expect(authDatabasePath).toBe(":memory:");

    const realDbPath = resolve("data/modelverse-auth.sqlite");
    const before = existsSync(realDbPath) ? statSync(realDbPath) : null;

    const email = `isolated-${randomBytes(3).toString("hex")}@example.com`;
    await registerUser(app, email);

    if (before) {
      const after = statSync(realDbPath);
      expect(after.size).toBe(before.size);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    }
  });

  describe("Security Hardening", () => {
    it("forces public registration to role 'user' and rejects 'seller'/'admin'", async () => {
      const normalRes = await app.request("/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: `std-${randomBytes(3).toString("hex")}@example.com`,
          password: "TestPassword123!",
        }),
      });
      expect(normalRes.status).toBe(201);
      expect(((await normalRes.json()) as { user: { role: string } }).user.role).toBe("user");

      for (const forbiddenRole of ["seller", "admin", "superuser"]) {
        const badRes = await app.request("/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: `bad-${forbiddenRole}-${randomBytes(3).toString("hex")}@example.com`,
            password: "TestPassword123!",
            role: forbiddenRole,
          }),
        });
        expect(badRes.status).toBe(403);
      }
    });

    it("rate limits /auth/login, /auth/register, and /marketplace-api/checkout/*", async () => {
      const limitedApp = makeApp({
        authRateLimit: { limit: 2, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 1, windowSec: 60, policy: "checkout" },
      });

      const loginHeaders = { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.10" };
      for (let i = 0; i < 2; i++) {
        const res = await limitedApp.request("/auth/login", {
          method: "POST",
          headers: loginHeaders,
          body: JSON.stringify({ email: "nobody@example.com", password: "wrongpassword12" }),
        });
        expect(res.status).toBe(401);
      }
      const blockedLogin = await limitedApp.request("/auth/login", {
        method: "POST",
        headers: loginHeaders,
        body: JSON.stringify({ email: "nobody@example.com", password: "wrongpassword12" }),
      });
      expect(blockedLogin.status).toBe(429);
      expect(blockedLogin.headers.get("retry-after")).toBeTruthy();

      const regHeaders = { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.11" };
      for (let i = 0; i < 2; i++) {
        await limitedApp.request("/auth/register", {
          method: "POST",
          headers: regHeaders,
          body: JSON.stringify({ email: "invalid-email", password: "short" }),
        });
      }
      const blockedReg = await limitedApp.request("/auth/register", {
        method: "POST",
        headers: regHeaders,
        body: JSON.stringify({ email: "invalid-email", password: "short" }),
      });
      expect(blockedReg.status).toBe(429);

      const { cookie: buyerCookie } = createDirectUser(
        `rl-buyer-${randomBytes(3).toString("hex")}@example.com`,
        "user",
      );
      const coHeaders = { cookie: buyerCookie, "x-forwarded-for": "203.0.113.12" };
      const firstCo = await limitedApp.request("/marketplace-api/checkout/99999", {
        method: "POST",
        headers: coHeaders,
      });
      expect(firstCo.status).toBe(404);
      const blockedCo = await limitedApp.request("/marketplace-api/checkout/99999", {
        method: "POST",
        headers: coHeaders,
      });
      expect(blockedCo.status).toBe(429);
    });

    it("blocks localhost, private IPs, and cloud metadata URLs in marketplace listings", async () => {
      const { cookie: sellerCookie } = createDirectUser(
        `ssrf-seller-${randomBytes(3).toString("hex")}@example.com`,
        "seller",
      );

      const unsafeUrls = [
        "http://localhost:8787/secret",
        "http://127.0.0.1/admin",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.5/internal.glb",
        "http://192.168.1.10/asset.glb",
        "http://[::1]/asset.glb",
        "http://[::ffff:127.0.0.1]/asset.glb",
        "file:///etc/passwd",
      ];

      for (const badUrl of unsafeUrls) {
        const res = await app.request("/marketplace-api/listings", {
          method: "POST",
          headers: { "Content-Type": "application/json", cookie: sellerCookie },
          body: JSON.stringify({
            title: "Unsafe Asset",
            description: "Should be rejected",
            category: "3D Models",
            price_cents: 50000,
            asset_url: badUrl,
          }),
        });
        expect(res.status, badUrl).toBe(400);
      }

      const badThumbRes = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: sellerCookie },
        body: JSON.stringify({
          title: "Unsafe Thumb",
          description: "Should reject internal thumbnail",
          category: "3D Models",
          price_cents: 50000,
          asset_url: "https://cdn.example.com/model.glb",
          thumbnail_url: "http://169.254.169.254/thumb.png",
        }),
      });
      expect(badThumbRes.status).toBe(400);
    });

    it("enforces configurable CORS origins and adds Secure flag to HTTPS/production cookies", async () => {
      const allowedRes = await app.request("/auth/me", {
        headers: { Origin: "https://allowed.modelverse.test" },
      });
      expect(allowedRes.headers.get("access-control-allow-origin")).toBe("https://allowed.modelverse.test");
      expect(allowedRes.headers.get("access-control-allow-credentials")).toBe("true");

      const blockedRes = await app.request("/auth/me", {
        headers: { Origin: "https://evil.example" },
      });
      expect(blockedRes.headers.get("access-control-allow-origin")).toBeFalsy();

      const httpsReg = await app.request("/auth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify({
          email: `https-user-${randomBytes(3).toString("hex")}@example.com`,
          password: "TestPassword123!",
        }),
      });
      expect(httpsReg.status).toBe(201);
      expect(httpsReg.headers.get("set-cookie")).toContain("; Secure");
    });

    it("does not leak internal errors on HTTP 500", async () => {
      const brokenSvc = new AssetService({
        providers: [
          {
            ...fakeProvider,
            id: "explode",
            async search() {
              throw new Error("SQLITE_SECRET_PATH: /var/lib/private/db.sqlite");
            },
          },
        ],
        http: bytesHttp(),
      });
      const errApp = createApp(brokenSvc);
      const res = await errApp.request("/v1/assets/explode:missing");
      // Trigger unexpected error via a throwing route test: use /v1/search with provider throwing non-HttpError
      const failingApp = createApp(
        {
          listProviders: () => [],
          async getAsset() {
            throw new Error("SECRET_INTERNAL_DATABASE_DETAILS");
          },
          circuitBreaker: { getHealthReports: () => [] },
        } as unknown as AssetService,
      );
      const errRes = await failingApp.request("/v1/assets/fake:crate");
      expect(errRes.status).toBe(500);
      const body = (await errRes.json()) as { error: string };
      expect(body.error).toBe("Internal server error.");
      expect(body.error).not.toContain("SECRET_INTERNAL_DATABASE_DETAILS");
      void res;
    });
  });

  describe("Seller Listings, Ownership, Soft-Delete Archival & Revenue Stats", () => {
    it("saves active/draft status on create and edit, and enforces seller ownership", async () => {
      const sellerA = createDirectUser(`seller-a-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const sellerB = createDirectUser(`seller-b-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`buyer-${randomBytes(3).toString("hex")}@example.com`, "user");

      // Normal user cannot create listings
      const forbiddenCreate = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          title: "Unauthorized",
          description: "Nope",
          category: "HDRIs",
          price_cents: 1000,
          asset_url: "https://cdn.example.com/hdri.hdr",
        }),
      });
      expect(forbiddenCreate.status).toBe(403);

      // Seller A creates a draft listing
      const createDraft = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: sellerA.cookie },
        body: JSON.stringify({
          title: "Forest HDRI Pack",
          description: "8K forest panorama",
          category: "HDRIs",
          price_cents: 49900,
          asset_url: "https://cdn.example.com/forest.hdr",
          status: "draft",
        }),
      });
      expect(createDraft.status).toBe(201);
      const { id: listingId, status: createdStatus } = (await createDraft.json()) as { id: number; status: string };
      expect(createdStatus).toBe("draft");

      // Draft is hidden from public catalog
      const publicWhileDraft = await app.request("/marketplace-api/listings?category=HDRIs");
      const draftList = ((await publicWhileDraft.json()) as { listings: Array<{ id: number }> }).listings;
      expect(draftList.some((l) => l.id === listingId)).toBe(false);

      // Seller B cannot edit Seller A's listing
      const crossEdit = await app.request(`/marketplace-api/listings/${listingId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", cookie: sellerB.cookie },
        body: JSON.stringify({ title: "Hijacked" }),
      });
      expect(crossEdit.status).toBe(403);

      // Seller A publishes it via PATCH
      const publishRes = await app.request(`/marketplace-api/listings/${listingId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", cookie: sellerA.cookie },
        body: JSON.stringify({ status: "active" }),
      });
      expect(publishRes.status).toBe(200);
      expect(((await publishRes.json()) as { status: string }).status).toBe("active");

      // Now visible publicly with seller_id and filterable by HDRIs
      const publicActive = await app.request("/marketplace-api/listings?category=HDRIs");
      const activeList = ((await publicActive.json()) as { listings: Array<{ id: number; seller_id: number }> }).listings;
      const found = activeList.find((l) => l.id === listingId);
      expect(found).toBeDefined();
      expect(found?.seller_id).toBe(sellerA.userId);
    });

    it("hard-deletes unpurchased listings and soft-archives purchased listings without breaking history", async () => {
      const seller = createDirectUser(`arch-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`arch-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");
      const admin = createDirectUser(`arch-admin-${randomBytes(3).toString("hex")}@example.com`, "admin");

      // 1. Create unpurchased listing and delete it -> hard delete
      const createFree = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Unpurchased Prop",
          description: "Will be hard deleted",
          category: "Props",
          price_cents: 19900,
          asset_url: "https://cdn.example.com/prop.glb",
        }),
      });
      const { id: unpurchasedId } = (await createFree.json()) as { id: number };
      const hardDel = await app.request(`/marketplace-api/listings/${unpurchasedId}`, {
        method: "DELETE",
        headers: { cookie: seller.cookie },
      });
      expect(hardDel.status).toBe(200);
      expect(((await hardDel.json()) as { archived: boolean }).archived).toBe(false);

      // 2. Create purchased listing
      const createPaid = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Modular Dungeon Kit",
          description: "Stone walls and torches",
          category: "Environments",
          price_cents: 79900,
          asset_url: "https://cdn.example.com/dungeon.glb",
        }),
      });
      const { id: purchasedId } = (await createPaid.json()) as { id: number };

      // Self-purchase blocked
      const selfBuy = await app.request(`/marketplace-api/checkout/${purchasedId}`, {
        method: "POST",
        headers: { cookie: seller.cookie },
      });
      expect(selfBuy.status).toBe(403);

      // Buyer purchases it
      const buyRes = await app.request(`/marketplace-api/checkout/${purchasedId}`, {
        method: "POST",
        headers: { cookie: buyer.cookie },
      });
      expect(buyRes.status).toBe(201);

      // Seller attempts to delete purchased listing -> archived (200), not 500 FK crash
      const softDel = await app.request(`/marketplace-api/listings/${purchasedId}`, {
        method: "DELETE",
        headers: { cookie: seller.cookie },
      });
      expect(softDel.status).toBe(200);
      expect(((await softDel.json()) as { archived: boolean }).archived).toBe(true);

      // Hidden from public marketplace
      const publicAfter = await app.request(`/marketplace-api/listings/${purchasedId}`);
      expect(publicAfter.status).toBe(404);

      // Archived listing cannot be edited
      const editArchived = await app.request(`/marketplace-api/listings/${purchasedId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({ status: "active" }),
      });
      expect(editArchived.status).toBe(409);

      // Buyer still retains purchase history
      const buyerHistory = await app.request("/marketplace-api/my-purchases", {
        headers: { cookie: buyer.cookie },
      });
      expect(buyerHistory.status).toBe(200);
      const purchases = ((await buyerHistory.json()) as { purchases: Array<{ listing_id: number }> }).purchases;
      expect(purchases.some((p) => p.listing_id === purchasedId)).toBe(true);

      // Verify admin stats only count completed purchases (exclude refunded rows) and exclude archived listings
      const createRefundedTarget = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Character Rig",
          description: "Rigged hero character",
          category: "Characters",
          price_cents: 120000,
          asset_url: "https://cdn.example.com/hero.glb",
        }),
      });
      const { id: charListingId } = (await createRefundedTarget.json()) as { id: number };
      const buyChar = await app.request(`/marketplace-api/checkout/${charListingId}`, {
        method: "POST",
        headers: { cookie: buyer.cookie },
      });
      expect(buyChar.status).toBe(201);
      const { purchase_id: charPurchaseId } = (await buyChar.json()) as { purchase_id: number };

      // Mark that second purchase as refunded in DB
      db.prepare("UPDATE marketplace_purchases SET status = 'refunded' WHERE id = ?").run(charPurchaseId);

      const statsBefore = await app.request("/auth/admin/stats", {
        headers: { cookie: admin.cookie },
      });
      expect(statsBefore.status).toBe(200);
      const statsData = (await statsBefore.json()) as {
        stats: { total_purchases: number; total_volume_cents: number; published_listings: number };
      };
      // Only completed purchase (79900) counts, not the refunded 120000 purchase
      const completedSum = (
        db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS vol FROM marketplace_purchases WHERE status = 'completed'").get() as {
          count: number;
          vol: number;
        }
      );
      expect(statsData.stats.total_purchases).toBe(completedSum.count);
      expect(statsData.stats.total_volume_cents).toBe(completedSum.vol);
    });
  });

  describe("Phase 2 – Protected Marketplace Asset Delivery", () => {
    it("hides raw asset_url in public listings and buyer-facing purchase responses", async () => {
      const seller = createDirectUser(`hide-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`hide-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");
      const secretSourceUrl = "https://private-bucket.example.com/assets/secret-mech-pack.glb";

      const createRes = await app.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Secret Mech Pack",
          description: "Protected commercial asset",
          category: "3D Models",
          price_cents: 99900,
          asset_url: secretSourceUrl,
        }),
      });
      expect(createRes.status).toBe(201);
      const { id: listingId } = (await createRes.json()) as { id: number };

      // Public list & single listing never return asset_url
      const pubListText = await (await app.request("/marketplace-api/listings")).text();
      expect(pubListText).not.toContain(secretSourceUrl);
      expect(pubListText).not.toContain("asset_url");

      const pubOneText = await (await app.request(`/marketplace-api/listings/${listingId}`)).text();
      expect(pubOneText).not.toContain(secretSourceUrl);
      expect(pubOneText).not.toContain("asset_url");

      // Buyer purchases the asset
      const buyRes = await app.request(`/marketplace-api/checkout/${listingId}`, {
        method: "POST",
        headers: { cookie: buyer.cookie },
      });
      expect(buyRes.status).toBe(201);
      const { purchase_id: purchaseId } = (await buyRes.json()) as { purchase_id: number };

      // Buyer purchase history returns protected download_url and NO raw asset_url
      const myPurchasesRes = await app.request("/marketplace-api/my-purchases", {
        headers: { cookie: buyer.cookie },
      });
      expect(myPurchasesRes.status).toBe(200);
      const myPurchasesText = await myPurchasesRes.text();
      expect(myPurchasesText).not.toContain(secretSourceUrl);
      expect(myPurchasesText).not.toContain("asset_url");

      const parsed = JSON.parse(myPurchasesText) as {
        purchases: Array<{ purchase_id: number; download_url: string | null; status: string }>;
      };
      const row = parsed.purchases.find((p) => p.purchase_id === purchaseId);
      expect(row?.status).toBe("completed");
      expect(row?.download_url).toBe(`/marketplace-api/purchases/${purchaseId}/download`);
    });

    it("enforces auth, buyer-only ownership, completed status, and logs successful downloads", async () => {
      const fetchCalls: string[] = [];
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        fetchCalls.push(url);
        if (url === "https://cdn.example.com/valid-model.glb") {
          return new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), {
            status: 200,
            headers: {
              "content-type": "model/gltf-binary",
              "content-length": "4",
              "set-cookie": "upstream_secret=leak",
              "www-authenticate": "Bearer secret",
            },
          });
        }
        return new Response("Not found", { status: 404 });
      };

      const dlApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        marketplaceFetch: mockFetch,
      });

      const seller = createDirectUser(`dl-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`dl-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");
      const otherBuyer = createDirectUser(`dl-other-${randomBytes(3).toString("hex")}@example.com`, "user");

      const createRes = await dlApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "SciFi Crate",
          description: "Game-ready crate",
          category: "3D Models",
          price_cents: 45000,
          asset_url: "https://cdn.example.com/valid-model.glb",
        }),
      });
      const { id: listingId } = (await createRes.json()) as { id: number };

      const buyRes = await dlApp.request(`/marketplace-api/checkout/${listingId}`, {
        method: "POST",
        headers: { cookie: buyer.cookie },
      });
      expect(buyRes.status).toBe(201);
      const { purchase_id: purchaseId } = (await buyRes.json()) as { purchase_id: number };

      // 1. Unauthenticated rejected (401)
      const unauthRes = await dlApp.request(`/marketplace-api/purchases/${purchaseId}/download`);
      expect(unauthRes.status).toBe(401);

      // 2. Invalid / non-existent purchase IDs rejected
      expect((await dlApp.request("/marketplace-api/purchases/abc/download", { headers: { cookie: buyer.cookie } })).status).toBe(400);
      expect((await dlApp.request("/marketplace-api/purchases/9999999/download", { headers: { cookie: buyer.cookie } })).status).toBe(404);

      // 3. Another user cannot download (403)
      const otherRes = await dlApp.request(`/marketplace-api/purchases/${purchaseId}/download`, {
        headers: { cookie: otherBuyer.cookie },
      });
      expect(otherRes.status).toBe(403);

      // 4. Seller cannot download buyer's purchase (403)
      const sellerRes = await dlApp.request(`/marketplace-api/purchases/${purchaseId}/download`, {
        headers: { cookie: seller.cookie },
      });
      expect(sellerRes.status).toBe(403);
      expect(fetchCalls.length).toBe(0);

      // 5. Authorized buyer downloads successfully with safe headers & stripped upstream secrets
      const okRes = await dlApp.request(`/marketplace-api/purchases/${purchaseId}/download`, {
        headers: { cookie: buyer.cookie },
      });
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("content-disposition")).toBe('attachment; filename="SciFi-Crate.glb"');
      expect(okRes.headers.get("content-type")).toBe("model/gltf-binary");
      expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(okRes.headers.get("cache-control")).toBe("private, no-store");
      expect(okRes.headers.get("set-cookie")).toBeNull();
      expect(okRes.headers.get("www-authenticate")).toBeNull();
      const bytes = new Uint8Array(await okRes.arrayBuffer());
      expect(Array.from(bytes)).toEqual([0x67, 0x6c, 0x54, 0x46]);

      // 6. Download logged in marketplace_downloads and exposed via /my-downloads
      const dlHistRes = await dlApp.request("/marketplace-api/my-downloads", {
        headers: { cookie: buyer.cookie },
      });
      expect(dlHistRes.status).toBe(200);
      const dlHist = (await dlHistRes.json()) as {
        downloads: Array<{ purchase_id: number; listing_id: number; listing_title: string }>;
      };
      expect(dlHist.downloads.length).toBe(1);
      expect(dlHist.downloads[0]?.purchase_id).toBe(purchaseId);

      // 7. Refunded purchase is rejected (403) and download_url becomes null
      db.prepare("UPDATE marketplace_purchases SET status = 'refunded' WHERE id = ?").run(purchaseId);
      const refundedDl = await dlApp.request(`/marketplace-api/purchases/${purchaseId}/download`, {
        headers: { cookie: buyer.cookie },
      });
      expect(refundedDl.status).toBe(403);

      const refundedPurchases = (await (
        await dlApp.request("/marketplace-api/my-purchases", { headers: { cookie: buyer.cookie } })
      ).json()) as { purchases: Array<{ purchase_id: number; download_url: string | null }> };
      expect(refundedPurchases.purchases.find((p) => p.purchase_id === purchaseId)?.download_url).toBeNull();
    });

    it("blocks redirect-based SSRF, unsafe stored URLs, upstream errors, and timeouts without logging downloads", async () => {
      const mockFetch: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "https://evil-redirect.example.com/start") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          });
        }
        if (url === "https://localhost-redirect.example.com/start") {
          return new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1:8787/auth/admin/users" },
          });
        }
        if (url === "https://safe-redirect.example.com/start") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://cdn.example.com/final.zip" },
          });
        }
        if (url === "https://cdn.example.com/final.zip") {
          return new Response("<html><script>alert(1)</script></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          });
        }
        if (url === "https://timeout.example.com/slow.glb") {
          const err = new Error("Timed out");
          err.name = "TimeoutError";
          throw err;
        }
        return new Response("missing", { status: 404 });
      };

      const dlApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        marketplaceFetch: mockFetch,
      });

      const seller = createDirectUser(`ssrf2-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`ssrf2-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");

      async function createAndBuy(title: string, assetUrl: string) {
        const lRes = await dlApp.request("/marketplace-api/listings", {
          method: "POST",
          headers: { "Content-Type": "application/json", cookie: seller.cookie },
          body: JSON.stringify({
            title,
            description: "Test asset",
            category: "3D Models",
            price_cents: 10000,
            asset_url: assetUrl,
          }),
        });
        expect(lRes.status).toBe(201);
        const { id: lid } = (await lRes.json()) as { id: number };
        const pRes = await dlApp.request(`/marketplace-api/checkout/${lid}`, {
          method: "POST",
          headers: { cookie: buyer.cookie },
        });
        expect(pRes.status).toBe(201);
        const { purchase_id: pid } = (await pRes.json()) as { purchase_id: number };
        return { lid, pid };
      }

      // 1. Metadata SSRF redirect blocked
      const meta = await createAndBuy("Meta Redirect", "https://evil-redirect.example.com/start");
      expect((await dlApp.request(`/marketplace-api/purchases/${meta.pid}/download`, { headers: { cookie: buyer.cookie } })).status).toBe(403);

      // 2. Localhost SSRF redirect blocked
      const local = await createAndBuy("Local Redirect", "https://localhost-redirect.example.com/start");
      expect((await dlApp.request(`/marketplace-api/purchases/${local.pid}/download`, { headers: { cookie: buyer.cookie } })).status).toBe(403);

      // 3. Unsafe URL directly injected into DB rejected
      const directUnsafe = await createAndBuy("DB Tamper", "https://cdn.example.com/ok.glb");
      db.prepare("UPDATE marketplace_listings SET asset_url = 'http://127.0.0.1/secret' WHERE id = ?").run(directUnsafe.lid);
      expect((await dlApp.request(`/marketplace-api/purchases/${directUnsafe.pid}/download`, { headers: { cookie: buyer.cookie } })).status).toBe(403);

      // 4. Upstream 404 -> 404
      const missing = await createAndBuy("Missing File", "https://cdn.example.com/missing.glb");
      expect((await dlApp.request(`/marketplace-api/purchases/${missing.pid}/download`, { headers: { cookie: buyer.cookie } })).status).toBe(404);

      // 5. Upstream timeout -> 504
      const slow = await createAndBuy("Slow File", "https://timeout.example.com/slow.glb");
      expect((await dlApp.request(`/marketplace-api/purchases/${slow.pid}/download`, { headers: { cookie: buyer.cookie } })).status).toBe(504);

      // None of the 5 failures above should be logged in marketplace_downloads
      const countBeforeValid = (
        db.prepare("SELECT COUNT(*) AS count FROM marketplace_downloads WHERE buyer_id = ?").get(buyer.userId) as { count: number }
      ).count;
      expect(countBeforeValid).toBe(0);

      // 6. Valid public redirect succeeds and neutralizes text/html content-type to application/octet-stream
      const safe = await createAndBuy("Safe Redirect", "https://safe-redirect.example.com/start");
      const safeRes = await dlApp.request(`/marketplace-api/purchases/${safe.pid}/download`, {
        headers: { cookie: buyer.cookie },
      });
      expect(safeRes.status).toBe(200);
      expect(safeRes.headers.get("content-type")).toBe("application/octet-stream");
      expect(safeRes.headers.get("content-disposition")).toBe('attachment; filename="Safe-Redirect.zip"');

      const countAfterValid = (
        db.prepare("SELECT COUNT(*) AS count FROM marketplace_downloads WHERE buyer_id = ?").get(buyer.userId) as { count: number }
      ).count;
      expect(countAfterValid).toBe(1);
    });
  });

  describe("Phase 3 – Razorpay Checkout, Verification, Webhooks & Revenue Separation", () => {
    const KEY_SECRET = "test_only_key_secret_hmac";
    const WEBHOOK_SECRET = "test_only_webhook_secret_hmac";

    function signCheckout(orderId: string, paymentId: string) {
      return createHmac("sha256", KEY_SECRET).update(`${orderId}|${paymentId}`).digest("hex");
    }

    function signWebhook(rawBody: string) {
      return createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");
    }

    function createMockGateway(overrides: Partial<{
      nextOrderId: string;
      orderLookup: (id: string) => RazorpayOrderRecord;
      paymentLookup: (id: string) => RazorpayPaymentRecord;
    }> = {}): RazorpayGateway {
      let seq = 0;
      const orders = new Map<string, RazorpayOrderRecord>();
      return {
        keyId: "rzp_test_mock_public_key",
        isConfigured: () => true,
        hasWebhookSecret: () => true,
        async createOrder(params) {
          seq += 1;
          const id = overrides.nextOrderId ?? `order_mock_${seq}_${randomBytes(3).toString("hex")}`;
          const rec: RazorpayOrderRecord = {
            id,
            amount: params.amount,
            currency: params.currency,
            status: "created",
            receipt: params.receipt,
          };
          orders.set(id, rec);
          return rec;
        },
        async fetchOrder(orderId) {
          if (overrides.orderLookup) return overrides.orderLookup(orderId);
          const stored = orders.get(orderId);
          return {
            id: orderId,
            amount: stored?.amount ?? 49900,
            currency: stored?.currency ?? "INR",
            status: "paid",
          };
        },
        async fetchPayment(paymentId) {
          if (overrides.paymentLookup) return overrides.paymentLookup(paymentId);
          return {
            id: paymentId,
            order_id: [...orders.keys()].at(-1) ?? "order_unknown",
            amount: 49900,
            currency: "INR",
            status: "captured",
            method: "upi",
          };
        },
        verifyCheckoutSignature(orderId, paymentId, signature) {
          return signCheckout(orderId, paymentId) === signature;
        },
        verifyWebhookSignature(rawBody, signature) {
          return signWebhook(rawBody) === signature;
        },
      };
    }

    it("fails gracefully with 503 when Razorpay credentials are not configured", async () => {
      const unconfiguredApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        razorpayGateway: null,
      });

      const seller = createDirectUser(`nocfg-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`nocfg-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");

      const lRes = await unconfiguredApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Unconfigured Checkout Asset",
          description: "Paid model",
          category: "3D Models",
          price_cents: 49900,
          asset_url: "https://cdn.example.com/asset.glb",
        }),
      });
      const { id: listingId } = (await lRes.json()) as { id: number };

      const orderRes = await unconfiguredApp.request("/marketplace-api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({ listing_id: listingId }),
      });
      expect(orderRes.status).toBe(503);
      expect(((await orderRes.json()) as { configured?: boolean }).configured).toBe(false);
    });

    it("enforces server-side SQLite price, rejects unauthenticated/self purchases, supports idempotency, and grants entitlement only after verified capture", async () => {
      let createdOrderAmount = 0;
      let latestOrderId = "";
      let createCalls = 0;

      const gateway = createMockGateway({
        orderLookup: (orderId) => ({
          id: orderId,
          amount: 49900,
          currency: "INR",
          status: "paid",
        }),
        paymentLookup: (paymentId) => ({
          id: paymentId,
          order_id: latestOrderId,
          amount: 49900,
          currency: "INR",
          status: "captured",
          method: "card",
        }),
      });
      const origCreate = gateway.createOrder.bind(gateway);
      gateway.createOrder = async (params) => {
        createCalls += 1;
        createdOrderAmount = params.amount;
        const o = await origCreate(params);
        latestOrderId = o.id;
        return o;
      };

      const rzpApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        razorpayGateway: gateway,
      });

      const seller = createDirectUser(`rzp-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`rzp-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");
      const otherBuyer = createDirectUser(`rzp-other-${randomBytes(3).toString("hex")}@example.com`, "user");

      const lRes = await rzpApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Verified Mech Bundle",
          description: "Rigged GLB + PBR maps",
          category: "3D Models",
          price_cents: 49900,
          asset_url: "https://cdn.example.com/mech-bundle.glb",
        }),
      });
      const { id: listingId } = (await lRes.json()) as { id: number };

      // 1. Unauthenticated rejected
      expect(
        (
          await rzpApp.request("/marketplace-api/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ listing_id: listingId }),
          })
        ).status,
      ).toBe(401);

      // 2. Self-purchase rejected
      expect(
        (
          await rzpApp.request("/marketplace-api/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json", cookie: seller.cookie },
            body: JSON.stringify({ listing_id: listingId }),
          })
        ).status,
      ).toBe(403);

      // 3. Tampered frontend price/currency/seller_id is ignored -> uses 49900 INR from SQLite
      const orderRes = await rzpApp.request("/marketplace-api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          listing_id: listingId,
          amount_paise: 100,
          price_cents: 1,
          currency: "USD",
          seller_id: buyer.userId,
          idempotency_key: "attempt-key-1",
        }),
      });
      expect(orderRes.status).toBe(201);
      const orderBody = (await orderRes.json()) as {
        razorpay_order_id: string;
        amount_paise: number;
        currency: string;
        key_id: string;
      };
      expect(createdOrderAmount).toBe(49900);
      expect(orderBody.amount_paise).toBe(49900);
      expect(orderBody.currency).toBe("INR");
      expect(orderBody.key_id).toBe("rzp_test_mock_public_key");

      // 4. Same idempotency_key returns existing order without calling Razorpay again
      const retrySameKey = await rzpApp.request("/marketplace-api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          listing_id: listingId,
          idempotency_key: "attempt-key-1",
        }),
      });
      expect(retrySameKey.status).toBe(200);
      expect(createCalls).toBe(1);

      // 5. No entitlement before verified payment
      const beforePurchases = (await (
        await rzpApp.request("/marketplace-api/my-purchases", { headers: { cookie: buyer.cookie } })
      ).json()) as { purchases: unknown[] };
      expect(beforePurchases.purchases.length).toBe(0);

      // 6. Wrong buyer cannot verify someone else's order
      const validPaymentId = "pay_mock_valid_1";
      const validSig = signCheckout(orderBody.razorpay_order_id, validPaymentId);
      const wrongBuyerVerify = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: otherBuyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: orderBody.razorpay_order_id,
          razorpay_payment_id: validPaymentId,
          razorpay_signature: validSig,
        }),
      });
      expect(wrongBuyerVerify.status).toBe(403);

      // 7. Invalid signature rejected (400), no purchase granted
      const badSigVerify = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: orderBody.razorpay_order_id,
          razorpay_payment_id: validPaymentId,
          razorpay_signature: "tampered_signature",
        }),
      });
      expect(badSigVerify.status).toBe(400);

      // 8. Valid verification grants purchase entitlement
      const verifyOk = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: orderBody.razorpay_order_id,
          razorpay_payment_id: validPaymentId,
          razorpay_signature: validSig,
        }),
      });
      expect(verifyOk.status).toBe(200);
      const verifyBody = (await verifyOk.json()) as { success: boolean; purchase_id: number };
      expect(verifyBody.success).toBe(true);

      // 9. Duplicate verification is idempotent and creates no duplicate purchase rows
      const dupVerify = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: orderBody.razorpay_order_id,
          razorpay_payment_id: validPaymentId,
          razorpay_signature: validSig,
        }),
      });
      expect(dupVerify.status).toBe(200);
      expect(((await dupVerify.json()) as { already_verified?: boolean; purchase_id: number }).already_verified).toBe(true);

      const purchaseRows = db
        .prepare("SELECT * FROM marketplace_purchases WHERE buyer_id = ? AND listing_id = ?")
        .all(buyer.userId, listingId) as Array<{ payment_provider: string; payment_id: string; status: string }>;
      expect(purchaseRows.length).toBe(1);
      expect(purchaseRows[0]?.payment_provider).toBe("razorpay");
      expect(purchaseRows[0]?.payment_id).toBe(validPaymentId);
    });

    it("rejects uncaptured payments, wrong amount/currency, and handles payment failures + retries", async () => {
      let paymentStatus: "authorized" | "captured" | "failed" = "authorized";
      let paymentAmount = 35000;
      let paymentCurrency = "INR";
      let orderStatus = "created";

      const gateway = createMockGateway({
        orderLookup: (orderId) => ({
          id: orderId,
          amount: 35000,
          currency: "INR",
          status: orderStatus,
        }),
        paymentLookup: (paymentId) => ({
          id: paymentId,
          order_id: latestOrderId,
          amount: paymentAmount,
          currency: paymentCurrency,
          status: paymentStatus,
        }),
      });
      let latestOrderId = "";
      const origCreate = gateway.createOrder.bind(gateway);
      gateway.createOrder = async (p) => {
        const o = await origCreate(p);
        latestOrderId = o.id;
        return o;
      };

      const rzpApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        razorpayGateway: gateway,
      });

      const seller = createDirectUser(`fail-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`fail-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");

      const lRes = await rzpApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Stone Texture Pack",
          description: "4K seamless textures",
          category: "Textures",
          price_cents: 35000,
          asset_url: "https://cdn.example.com/stone.zip",
        }),
      });
      const { id: listingId } = (await lRes.json()) as { id: number };

      const o1 = (await (
        await rzpApp.request("/marketplace-api/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json", cookie: buyer.cookie },
          body: JSON.stringify({ listing_id: listingId }),
        })
      ).json()) as { razorpay_order_id: string };

      const pay1 = "pay_mock_fail_1";
      const sig1 = signCheckout(o1.razorpay_order_id, pay1);

      // 1. Uncaptured ('authorized' and order 'created') -> 402 rejected
      const uncapturedRes = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: o1.razorpay_order_id,
          razorpay_payment_id: pay1,
          razorpay_signature: sig1,
        }),
      });
      expect(uncapturedRes.status).toBe(402);

      // 2. Wrong amount -> 400 rejected
      paymentStatus = "captured";
      orderStatus = "paid";
      paymentAmount = 100;
      const wrongAmtRes = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: o1.razorpay_order_id,
          razorpay_payment_id: pay1,
          razorpay_signature: sig1,
        }),
      });
      expect(wrongAmtRes.status).toBe(400);

      // 3. Wrong currency -> 400 rejected
      paymentAmount = 35000;
      paymentCurrency = "USD";
      const wrongCurrRes = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: o1.razorpay_order_id,
          razorpay_payment_id: pay1,
          razorpay_signature: sig1,
        }),
      });
      expect(wrongCurrRes.status).toBe(400);

      // 4. Record failure and retry safely with a new order
      paymentCurrency = "INR";
      const failLog = await rzpApp.request("/marketplace-api/payments/failure", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: o1.razorpay_order_id,
          razorpay_payment_id: pay1,
          reason: "Insufficient funds",
          code: "BAD_REQUEST_ERROR",
        }),
      });
      expect(failLog.status).toBe(200);

      const o2Res = await rzpApp.request("/marketplace-api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({ listing_id: listingId }),
      });
      expect(o2Res.status).toBe(201);
      const o2 = (await o2Res.json()) as { razorpay_order_id: string };
      expect(o2.razorpay_order_id).not.toBe(o1.razorpay_order_id);

      const pay2 = "pay_mock_retry_ok";
      const sig2 = signCheckout(o2.razorpay_order_id, pay2);
      const retryVerify = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: o2.razorpay_order_id,
          razorpay_payment_id: pay2,
          razorpay_signature: sig2,
        }),
      });
      expect(retryVerify.status).toBe(200);
    });

    it("verifies Razorpay webhooks, handles out-of-order/duplicate events, processes refunds, and separates real vs simulated revenue", async () => {
      let latestOrderId = "";
      const gateway = createMockGateway({
        orderLookup: (orderId) => ({
          id: orderId,
          amount: 25000,
          currency: "INR",
          status: "paid",
        }),
        paymentLookup: (paymentId) => ({
          id: paymentId,
          order_id: latestOrderId,
          amount: 25000,
          currency: "INR",
          status: "captured",
        }),
      });
      const origCreate = gateway.createOrder.bind(gateway);
      gateway.createOrder = async (p) => {
        const o = await origCreate(p);
        latestOrderId = o.id;
        return o;
      };

      const rzpApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        razorpayGateway: gateway,
        marketplaceFetch: async () =>
          new Response(new Uint8Array([1, 2, 3]), {
            status: 200,
            headers: { "content-type": "application/octet-stream" },
          }),
      });

      const seller = createDirectUser(`wh-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`wh-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");
      const admin = createDirectUser(`wh-admin-${randomBytes(3).toString("hex")}@example.com`, "admin");

      // Create one paid listing, one simulated listing, and one free listing
      const paidListingRes = await rzpApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Webhook Paid Asset",
          description: "Paid PBR pack",
          category: "Materials",
          price_cents: 25000,
          asset_url: "https://cdn.example.com/paid.zip",
        }),
      });
      const { id: paidId } = (await paidListingRes.json()) as { id: number };

      const simListingRes = await rzpApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Legacy Demo Asset",
          description: "Simulated purchase item",
          category: "Props",
          price_cents: 99900,
          asset_url: "https://cdn.example.com/demo.zip",
        }),
      });
      const { id: simId } = (await simListingRes.json()) as { id: number };

      const freeListingRes = await rzpApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Community Free Tree",
          description: "Free CC0 asset",
          category: "3D Models",
          price_cents: 0,
          asset_url: "https://cdn.example.com/free-tree.glb",
        }),
      });
      const { id: freeId } = (await freeListingRes.json()) as { id: number };

      // 1. Free asset flow: /orders rejects 0 INR, /claim succeeds
      expect(
        (
          await rzpApp.request("/marketplace-api/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json", cookie: buyer.cookie },
            body: JSON.stringify({ listing_id: freeId }),
          })
        ).status,
      ).toBe(400);

      const claimRes = await rzpApp.request(`/marketplace-api/listings/${freeId}/claim`, {
        method: "POST",
        headers: { cookie: buyer.cookie },
      });
      expect(claimRes.status).toBe(201);
      expect(((await claimRes.json()) as { free: boolean }).free).toBe(true);

      // Paid asset cannot be claimed for free
      expect(
        (
          await rzpApp.request(`/marketplace-api/listings/${paidId}/claim`, {
            method: "POST",
            headers: { cookie: buyer.cookie },
          })
        ).status,
      ).toBe(400);

      // 2. Record a simulated demo checkout (non-production) — must NOT count as real Razorpay revenue
      const simRes = await rzpApp.request(`/marketplace-api/checkout/${simId}`, {
        method: "POST",
        headers: { cookie: buyer.cookie },
      });
      expect(simRes.status).toBe(201);

      // Production mode blocks simulated checkout
      const prevEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        const prodSimRes = await rzpApp.request(`/marketplace-api/checkout/${paidId}`, {
          method: "POST",
          headers: { cookie: buyer.cookie },
        });
        expect(prodSimRes.status).toBe(403);
      } finally {
        process.env.NODE_ENV = prevEnv;
      }

      // 3. Create Razorpay order, then deliver webhook BEFORE frontend verification!
      const orderRes = await rzpApp.request("/marketplace-api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({ listing_id: paidId }),
      });
      const { razorpay_order_id: rzpOrderId } = (await orderRes.json()) as { razorpay_order_id: string };
      const rzpPayId = "pay_webhook_first_1";

      const capturedBody = JSON.stringify({
        event: "payment.captured",
        payload: {
          payment: {
            entity: {
              id: rzpPayId,
              order_id: rzpOrderId,
              amount: 25000,
              currency: "INR",
              status: "captured",
              method: "netbanking",
            },
          },
        },
      });

      // Invalid webhook signature rejected & does NOT grant entitlement
      const badWh = await rzpApp.request("/marketplace-api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": "bad_sig",
          "x-razorpay-event-id": "evt_bad_1",
        },
        body: capturedBody,
      });
      expect(badWh.status).toBe(400);

      // Valid webhook grants entitlement cleanly
      const okWh = await rzpApp.request("/marketplace-api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": signWebhook(capturedBody),
          "x-razorpay-event-id": "evt_captured_1",
        },
        body: capturedBody,
      });
      expect(okWh.status).toBe(200);
      expect(((await okWh.json()) as { received: boolean }).received).toBe(true);

      // Duplicate webhook delivery is ignored idempotently
      const dupWh = await rzpApp.request("/marketplace-api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": signWebhook(capturedBody),
          "x-razorpay-event-id": "evt_captured_1",
        },
        body: capturedBody,
      });
      expect(dupWh.status).toBe(200);
      expect(((await dupWh.json()) as { duplicate?: boolean }).duplicate).toBe(true);

      // Frontend verification afterwards still succeeds cleanly without duplicating
      const lateVerify = await rzpApp.request("/marketplace-api/payments/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({
          razorpay_order_id: rzpOrderId,
          razorpay_payment_id: rzpPayId,
          razorpay_signature: signCheckout(rzpOrderId, rzpPayId),
        }),
      });
      expect(lateVerify.status).toBe(200);
      const lateData = (await lateVerify.json()) as { already_verified?: boolean; purchase_id: number };
      expect(lateData.already_verified).toBe(true);

      // 4. Verify seller summary & admin stats separate Razorpay revenue (25000) from simulated volume
      const salesRes = await rzpApp.request("/marketplace-api/my-sales", {
        headers: { cookie: seller.cookie },
      });
      expect(salesRes.status).toBe(200);
      const salesJson = (await salesRes.json()) as {
        summary: {
          razorpay_sales_count: number;
          razorpay_earnings_paise: number;
          simulated_sales_count: number;
          simulated_earnings_paise: number;
          free_claims_count: number;
        };
      };
      expect(salesJson.summary.razorpay_sales_count).toBe(1);
      expect(salesJson.summary.razorpay_earnings_paise).toBe(25000);
      expect(salesJson.summary.simulated_sales_count).toBe(1);
      expect(salesJson.summary.simulated_earnings_paise).toBe(99900);
      expect(salesJson.summary.free_claims_count).toBe(1);

      const adminStatsRes = await rzpApp.request("/auth/admin/stats", {
        headers: { cookie: admin.cookie },
      });
      const adminStats = (await adminStatsRes.json()) as {
        stats: { razorpay_revenue_paise: number; razorpay_purchases: number };
      };
      expect(adminStats.stats.razorpay_purchases).toBeGreaterThanOrEqual(1);
      expect(adminStats.stats.razorpay_revenue_paise).toBeGreaterThanOrEqual(25000);

      // 5. Refund webhook revokes entitlement and removes refunded amount from Razorpay earnings
      const refundBody = JSON.stringify({
        event: "refund.processed",
        payload: {
          refund: {
            entity: {
              id: "rfnd_mock_1",
              payment_id: rzpPayId,
              amount: 25000,
              currency: "INR",
              status: "processed",
            },
          },
        },
      });
      const refundWh = await rzpApp.request("/marketplace-api/webhooks/razorpay", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-razorpay-signature": signWebhook(refundBody),
          "x-razorpay-event-id": "evt_refund_1",
        },
        body: refundBody,
      });
      expect(refundWh.status).toBe(200);

      // Download access revoked immediately (403)
      const revokedDl = await rzpApp.request(`/marketplace-api/purchases/${lateData.purchase_id}/download`, {
        headers: { cookie: buyer.cookie },
      });
      expect(revokedDl.status).toBe(403);

      // Seller Razorpay earnings drop back to 0
      const salesAfterRefund = (await (
        await rzpApp.request("/marketplace-api/my-sales", { headers: { cookie: seller.cookie } })
      ).json()) as { summary: { razorpay_earnings_paise: number; razorpay_sales_count: number } };
      expect(salesAfterRefund.summary.razorpay_earnings_paise).toBe(0);
      expect(salesAfterRefund.summary.razorpay_sales_count).toBe(0);

      // CSP allows Razorpay only when allowRazorpay: true
      expect(buildCsp("<p></p>")).toContain("script-src 'self';");
      const rzpCsp = buildCsp("<p></p>", { allowRazorpay: true });
      expect(rzpCsp).toContain("https://checkout.razorpay.com");
      expect(rzpCsp).toContain("https://api.razorpay.com");
      expect(rzpCsp).toContain("frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com");
    });

    it("enforces order.paid payload consistency, atomic rollback/retry, and duplicate webhook idempotency", async () => {
      const gateway = createMockGateway();
      const hardenApp = makeApp({
        authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
        checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        razorpayGateway: gateway,
      });

      const seller = createDirectUser(`wh-hard-seller-${randomBytes(3).toString("hex")}@example.com`, "seller");
      const buyer = createDirectUser(`wh-hard-buyer-${randomBytes(3).toString("hex")}@example.com`, "user");

      const listingRes = await hardenApp.request("/marketplace-api/listings", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: seller.cookie },
        body: JSON.stringify({
          title: "Hardened Webhook Asset",
          description: "Asset for order.paid and rollback tests",
          category: "Materials",
          price_cents: 42000,
          asset_url: "https://cdn.example.com/hardened.zip",
        }),
      });
      expect(listingRes.status).toBe(201);
      const { id: listingId } = (await listingRes.json()) as { id: number };

      const orderRes = await hardenApp.request("/marketplace-api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", cookie: buyer.cookie },
        body: JSON.stringify({ listing_id: listingId }),
      });
      expect(orderRes.status).toBe(201);
      const { order_id: internalOrderId, razorpay_order_id: rzpOrderId } = (await orderRes.json()) as {
        order_id: number;
        razorpay_order_id: string;
      };

      const sendOrderPaidWebhook = async (eventId: string, bodyObj: Record<string, unknown>) => {
        const raw = JSON.stringify(bodyObj);
        return hardenApp.request("/marketplace-api/webhooks/razorpay", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-razorpay-signature": signWebhook(raw),
            "x-razorpay-event-id": eventId,
          },
          body: raw,
        });
      };

      const payId = `pay_hard_${randomBytes(4).toString("hex")}`;

      // 1. Mismatched paymentEntity.order_id and orderEntity.id -> rejected (400), no purchase, no webhook_events row
      const mismatchOrderRes = await sendOrderPaidWebhook(`evt_mismatch_ord_${randomBytes(3).toString("hex")}`, {
        event: "order.paid",
        payload: {
          order: { entity: { id: rzpOrderId, amount: 42000, currency: "INR", status: "paid" } },
          payment: {
            entity: {
              id: payId,
              order_id: "order_other_999",
              amount: 42000,
              currency: "INR",
              status: "captured",
            },
          },
        },
      });
      expect(mismatchOrderRes.status).toBe(400);

      // 2. Mismatched orderEntity.amount -> rejected (400), no purchase
      const mismatchAmountRes = await sendOrderPaidWebhook(`evt_mismatch_amt_${randomBytes(3).toString("hex")}`, {
        event: "order.paid",
        payload: {
          order: { entity: { id: rzpOrderId, amount: 100, currency: "INR", status: "paid" } },
          payment: {
            entity: {
              id: payId,
              order_id: rzpOrderId,
              amount: 42000,
              currency: "INR",
              status: "captured",
            },
          },
        },
      });
      expect(mismatchAmountRes.status).toBe(400);

      // 3. Mismatched orderEntity.currency -> rejected (400), no purchase
      const mismatchCurRes = await sendOrderPaidWebhook(`evt_mismatch_cur_${randomBytes(3).toString("hex")}`, {
        event: "order.paid",
        payload: {
          order: { entity: { id: rzpOrderId, amount: 42000, currency: "USD", status: "paid" } },
          payment: {
            entity: {
              id: payId,
              order_id: rzpOrderId,
              amount: 42000,
              currency: "INR",
              status: "captured",
            },
          },
        },
      });
      expect(mismatchCurRes.status).toBe(400);

      const purchasesAfterMismatches = db
        .prepare("SELECT COUNT(*) as cnt FROM marketplace_purchases WHERE order_id = ?")
        .get(internalOrderId) as { cnt: number };
      expect(purchasesAfterMismatches.cnt).toBe(0);

      // 4. Simulate mid-webhook failure during webhook_events insert after fulfillment SQL -> entire transaction rolls back
      const retryEventId = `evt_atomic_retry_${randomBytes(3).toString("hex")}`;
      const validOrderPaidPayload = {
        event: "order.paid",
        payload: {
          order: { entity: { id: rzpOrderId, amount: 42000, currency: "INR", status: "paid" } },
          payment: {
            entity: {
              id: payId,
              order_id: rzpOrderId,
              amount: 42000,
              currency: "INR",
              status: "captured",
              method: "upi",
            },
          },
        },
      };

      db.exec(`
        CREATE TEMP TRIGGER abort_webhook_event_insert
        BEFORE INSERT ON webhook_events
        WHEN NEW.event_id = '${retryEventId}'
        BEGIN
          SELECT RAISE(ABORT, 'simulated_mid_webhook_crash');
        END;
      `);

      const crashedRes = await sendOrderPaidWebhook(retryEventId, validOrderPaidPayload);
      expect(crashedRes.status).toBe(500);

      db.exec("DROP TRIGGER IF EXISTS abort_webhook_event_insert");

      const orderAfterCrash = db
        .prepare("SELECT status FROM marketplace_orders WHERE id = ?")
        .get(internalOrderId) as { status: string };
      const purchasesAfterCrash = db
        .prepare("SELECT COUNT(*) as cnt FROM marketplace_purchases WHERE order_id = ?")
        .get(internalOrderId) as { cnt: number };
      const paymentsAfterCrash = db
        .prepare("SELECT COUNT(*) as cnt FROM marketplace_payments WHERE order_id = ?")
        .get(internalOrderId) as { cnt: number };
      const eventAfterCrash = db
        .prepare("SELECT COUNT(*) as cnt FROM webhook_events WHERE event_id = ?")
        .get(retryEventId) as { cnt: number };

      expect(orderAfterCrash.status).toBe("created");
      expect(purchasesAfterCrash.cnt).toBe(0);
      expect(paymentsAfterCrash.cnt).toBe(0);
      expect(eventAfterCrash.cnt).toBe(0);

      // 5. Retry after rollback completes cleanly and creates exactly one purchase & one webhook event
      const retryOkRes = await sendOrderPaidWebhook(retryEventId, validOrderPaidPayload);
      expect(retryOkRes.status).toBe(200);
      expect(((await retryOkRes.json()) as { received: boolean }).received).toBe(true);

      // 6. Duplicate delivery of the exact same webhook event is idempotent and does not duplicate purchases/revenue
      const dupRes = await sendOrderPaidWebhook(retryEventId, validOrderPaidPayload);
      expect(dupRes.status).toBe(200);
      expect(((await dupRes.json()) as { duplicate?: boolean }).duplicate).toBe(true);

      const purchasesFinal = db
        .prepare("SELECT COUNT(*) as cnt FROM marketplace_purchases WHERE order_id = ? AND status = 'completed'")
        .get(internalOrderId) as { cnt: number };
      expect(purchasesFinal.cnt).toBe(1);

      const salesSummary = (await (
        await hardenApp.request("/marketplace-api/my-sales", { headers: { cookie: seller.cookie } })
      ).json()) as { summary: { razorpay_sales_count: number; razorpay_earnings_paise: number } };
      expect(salesSummary.summary.razorpay_sales_count).toBe(1);
      expect(salesSummary.summary.razorpay_earnings_paise).toBe(42000);
    });

    it("starts safely when Razorpay env credentials are absent", async () => {
      const prevKeyId = process.env.RAZORPAY_KEY_ID;
      const prevKeySecret = process.env.RAZORPAY_KEY_SECRET;
      const prevWebhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
      delete process.env.RAZORPAY_KEY_ID;
      delete process.env.RAZORPAY_KEY_SECRET;
      delete process.env.RAZORPAY_WEBHOOK_SECRET;

      try {
        const noEnvApp = makeApp({
          authRateLimit: { limit: 100, windowSec: 60, policy: "auth" },
          checkoutRateLimit: { limit: 100, windowSec: 60, policy: "checkout" },
        });
        expect((await noEnvApp.request("/health")).status).toBe(200);
        expect((await noEnvApp.request("/marketplace-api/listings")).status).toBe(200);

        const whRes = await noEnvApp.request("/marketplace-api/webhooks/razorpay", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event: "payment.captured" }),
        });
        expect(whRes.status).toBe(503);
      } finally {
        if (prevKeyId !== undefined) process.env.RAZORPAY_KEY_ID = prevKeyId;
        if (prevKeySecret !== undefined) process.env.RAZORPAY_KEY_SECRET = prevKeySecret;
        if (prevWebhookSecret !== undefined) process.env.RAZORPAY_WEBHOOK_SECRET = prevWebhookSecret;
      }
    });
  });
});
