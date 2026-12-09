import { randomBytes, createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import argon2 from "argon2";
import { Hono, type Context } from "hono";

const rawDatabasePath = process.env.AUTH_DB_PATH?.trim() || "data/modelverse-auth.sqlite";
const isMemoryDatabase =
  rawDatabasePath === ":memory:" || rawDatabasePath.startsWith("file::memory:");
export const authDatabasePath = isMemoryDatabase ? rawDatabasePath : resolve(rawDatabasePath);
if (!isMemoryDatabase) {
  mkdirSync(dirname(authDatabasePath), { recursive: true });
}

export const db = new DatabaseSync(authDatabasePath);
db.exec("PRAGMA busy_timeout = 10000;");
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions(user_id);
`);

// Migrate existing users table to support approved sellers.
const usersSchema = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'"
).get() as { sql: string } | undefined;

if (usersSchema && !usersSchema.sql.includes("'seller'")) {
  db.exec("PRAGMA foreign_keys = OFF");

  try {
    db.exec("BEGIN IMMEDIATE");

    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user'
          CHECK (role IN ('user', 'seller', 'admin')),
        created_at INTEGER NOT NULL
      );

      INSERT INTO users_new (id, email, password_hash, role, created_at)
      SELECT id, email, password_hash, role, created_at FROM users;

      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
}

// Seller applications
db.exec(`
  CREATE TABLE IF NOT EXISTS seller_applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    business_name TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at INTEGER NOT NULL,
    reviewed_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS seller_applications_status
  ON seller_applications(status);
`);

// Asset download history
db.exec(`
  CREATE TABLE IF NOT EXISTS asset_downloads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL,
    asset_title TEXT NOT NULL,
    provider TEXT,
    asset_type TEXT,
    format TEXT,
    resolution TEXT,
    download_type TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS asset_downloads_user_id ON asset_downloads(user_id);
  CREATE INDEX IF NOT EXISTS asset_downloads_created_at ON asset_downloads(created_at);
  CREATE INDEX IF NOT EXISTS asset_downloads_asset_id ON asset_downloads(asset_id);
`);


const SESSION_COOKIE = "modelverse_session";
const SESSION_LIFETIME_SECONDS = 60 * 60 * 24 * 7;

export type User = {
  id: number;
  email: string;
  role: "user" | "seller" | "admin";
  created_at?: number;
};
function publicUser(row: Record<string, unknown>): User {
  const role = row.role;

  return {
    id: Number(row.id),
    email: String(row.email),
    role: role === "admin" || role === "seller" ? role : "user",
    created_at: row.created_at ? Number(row.created_at) : undefined,
  };
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function shouldUseSecureCookie(c?: Context): boolean {
  if (process.env.NODE_ENV === "production") return true;
  if (process.env.ASSET_SERVER_PUBLIC_URL?.startsWith("https://")) return true;
  if (!c) return false;
  const forwardedProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return forwardedProto === "https" || c.req.url.startsWith("https://");
}

function cookie(value: string, maxAge: number, secureFlag = false): string {
  const secure = secureFlag ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function tableExists(name: string): boolean {
  const row = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
  return Boolean(row);
}

function readCookie(header: string | undefined): string | undefined {
  if (!header) return undefined;
  for (const item of header.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0) continue;
    if (item.slice(0, separator).trim() === SESSION_COOKIE) {
      return item.slice(separator + 1).trim();
    }
  }
  return undefined;
}

function findUserForToken(token: string | undefined): User | null {
  if (!token) return null;
  const row = db.prepare(`
    SELECT users.id, users.email, users.role, users.created_at
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(hashToken(token), Math.floor(Date.now() / 1000)) as Record<string, unknown> | undefined;

  return row ? publicUser(row) : null;
}

function issueSession(userId: number): string {
  const token = randomBytes(32).toString("base64url");
  const expires = Math.floor(Date.now() / 1000) + SESSION_LIFETIME_SECONDS;
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), userId, expires);
  return token;
}

function validEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export const authRouter = new Hono();


authRouter.post("/register", async (c) => {
  let body: unknown;

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Please send valid JSON." }, 400);
  }

  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid registration details." }, 400);
  }

  const input = body as Record<string, unknown>;

  const email =
    typeof input.email === "string"
      ? input.email.trim().toLowerCase()
      : "";

  const password =
    typeof input.password === "string"
      ? input.password
      : "";

  // Public registration always creates a standard 'user' account (unless matching ADMIN_EMAIL).
  // Seller privileges are only granted through admin review.
  if (input.role !== undefined && input.role !== "user") {
    return c.json({
      error: "Direct registration as seller or admin is not allowed. Register as a user and apply for seller access."
    }, 403);
  }

  if (!validEmail(email)) {
    return c.json({ error: "Enter a valid email address." }, 400);
  }

  if (password.length < 12 || password.length > 128) {
    return c.json({
      error: "Password must be between 12 and 128 characters."
    }, 400);
  }

  try {
    const passwordHash = await argon2.hash(password);
    const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const assignedRole: User["role"] = adminEmail && email === adminEmail ? "admin" : "user";

    const result = db.prepare(`
      INSERT INTO users (email, password_hash, role, created_at)
      VALUES (?, ?, ?, ?)
    `).run(
      email,
      passwordHash,
      assignedRole,
      Math.floor(Date.now() / 1000)
    );

    const userId = Number(result.lastInsertRowid);

    const token = issueSession(userId);

    c.header("Set-Cookie", cookie(token, SESSION_LIFETIME_SECONDS, shouldUseSecureCookie(c)));

    return c.json({
      user: {
        id: userId,
        email,
        role: assignedRole
      }
    }, 201);

  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed: users.email/.test(error.message)
    ) {
      return c.json({
        error: "An account with that email already exists."
      }, 409);
    }

    throw error;
  }
});


authRouter.post("/login", async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Please send valid JSON." }, 400);
  }

  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid login details." }, 400);
  }

  const input = body as Record<string, unknown>;
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const password = typeof input.password === "string" ? input.password : "";

  if (!email || !password || password.length > 128) {
    return c.json({ error: "Invalid email or password." }, 401);
  }

  const row = db.prepare("SELECT * FROM users WHERE email = ?")
    .get(email) as Record<string, unknown> | undefined;

  if (!row || !(await argon2.verify(String(row.password_hash), password))) {
    return c.json({ error: "Invalid email or password." }, 401);
  }

  db.prepare("DELETE FROM sessions WHERE expires_at <= ?")
    .run(Math.floor(Date.now() / 1000));

  const token = issueSession(Number(row.id));
  c.header("Set-Cookie", cookie(token, SESSION_LIFETIME_SECONDS, shouldUseSecureCookie(c)));
  return c.json({ user: publicUser(row) });
});

authRouter.get("/me", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user) return c.json({ user: null }, 200);
  return c.json({ user });
});

authRouter.post("/logout", (c) => {
  const token = readCookie(c.req.header("cookie"));
  if (token) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  }
  c.header("Set-Cookie", cookie("", 0, shouldUseSecureCookie(c)));
  return c.json({ ok: true });
});

// Submit or resubmit a seller application.
authRouter.post("/seller/apply", async (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user) return c.json({ error: "Please log in first." }, 401);

  if (user.role === "seller" || user.role === "admin") {
    return c.json({ error: "Your account already has seller access." }, 409);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Please send valid JSON." }, 400);
  }

  if (!body || typeof body !== "object") {
    return c.json({ error: "Invalid application details." }, 400);
  }

  const input = body as Record<string, unknown>;
  const businessName =
    typeof input.businessName === "string" ? input.businessName.trim() : "";
  const description =
    typeof input.description === "string" ? input.description.trim() : "";

  if (!businessName || businessName.length > 100) {
    return c.json({ error: "Business name must be 1–100 characters." }, 400);
  }
  if (!description || description.length > 1000) {
    return c.json({ error: "Description must be 1–1000 characters." }, 400);
  }

  const existing = db.prepare(
    "SELECT id, status FROM seller_applications WHERE user_id = ?"
  ).get(user.id) as { id: number; status: string } | undefined;

  // Block only if an application is currently pending.
  // Rejected users—or former sellers demoted back to 'user' by an admin—may reapply.
  if (existing && existing.status === "pending") {
    return c.json({
      error: "You already have a pending seller application.",
      status: existing.status,
    }, 409);
  }

  const now = Math.floor(Date.now() / 1000);

  if (existing) {
    db.prepare(`
      UPDATE seller_applications
      SET business_name = ?, description = ?, status = 'pending',
          created_at = ?, reviewed_at = NULL
      WHERE user_id = ?
    `).run(businessName, description, now, user.id);
  } else {
    db.prepare(`
      INSERT INTO seller_applications
        (user_id, business_name, description, created_at)
      VALUES (?, ?, ?, ?)
    `).run(user.id, businessName, description, now);
  }

  return c.json({ message: "Seller application submitted.", status: "pending" }, 201);
});

// Check the logged-in user's seller application.
authRouter.get("/seller/application", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user) return c.json({ error: "Please log in first." }, 401);

  const application = db.prepare(`
    SELECT id, business_name, description, status, created_at, reviewed_at
    FROM seller_applications WHERE user_id = ?
  `).get(user.id);

  return c.json({ application, role: user.role });
});

// Admin: view all seller applications.
authRouter.get("/admin/seller-applications", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required." }, 403);
  }

  const applications = db.prepare(`
    SELECT seller_applications.id, seller_applications.user_id,
           users.email, seller_applications.business_name,
           seller_applications.description, seller_applications.status,
           seller_applications.created_at, seller_applications.reviewed_at
    FROM seller_applications
    JOIN users ON users.id = seller_applications.user_id
    ORDER BY seller_applications.created_at DESC
  `).all();

  return c.json({ applications });
});

// Admin: approve or reject a pending seller application.
authRouter.post("/admin/seller-applications/:id/review", async (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required." }, 403);
  }

  const applicationId = Number(c.req.param("id"));
  if (!Number.isSafeInteger(applicationId) || applicationId <= 0) {
    return c.json({ error: "Invalid application ID." }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Please send valid JSON." }, 400);
  }

  const status = body && typeof body === "object"
    ? (body as Record<string, unknown>).status
    : undefined;

  if (status !== "approved" && status !== "rejected") {
    return c.json({ error: "Status must be approved or rejected." }, 400);
  }

  const application = db.prepare(`
    SELECT user_id, status FROM seller_applications WHERE id = ?
  `).get(applicationId) as { user_id: number; status: string } | undefined;

  if (!application) {
    return c.json({ error: "Application not found." }, 404);
  }
  if (application.status !== "pending") {
    return c.json({ error: "This application has already been reviewed." }, 409);
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(`
      UPDATE seller_applications
      SET status = ?, reviewed_at = ?
      WHERE id = ? AND status = 'pending'
    `).run(status, Math.floor(Date.now() / 1000), applicationId);

    if (status === "approved") {
      db.prepare("UPDATE users SET role = 'seller' WHERE id = ?")
        .run(application.user_id);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return c.json({ message: `Seller application ${status}.`, status });
});

// Admin: view platform stats.
authRouter.get("/admin/stats", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required." }, 403);
  }

  const totalUsers = (db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number }).count;
  const totalSellers = (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'seller'").get() as { count: number }).count;
  const totalAdmins = (db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get() as { count: number }).count;
  const pendingApps = (db.prepare("SELECT COUNT(*) AS count FROM seller_applications WHERE status = 'pending'").get() as { count: number }).count;

  const hasListings = tableExists("marketplace_listings");
  const hasPurchases = tableExists("marketplace_purchases");

  const totalListings = hasListings
    ? (db.prepare("SELECT COUNT(*) AS count FROM marketplace_listings WHERE status != 'archived'").get() as { count: number }).count
    : 0;
  const publishedListings = hasListings
    ? (db.prepare("SELECT COUNT(*) AS count FROM marketplace_listings WHERE status = 'active'").get() as { count: number }).count
    : 0;
  const purchasesRow = hasPurchases
    ? (db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS volume FROM marketplace_purchases WHERE status = 'completed'").get() as { count: number; volume: number })
    : { count: 0, volume: 0 };

  const hasPaymentProviderCol = hasPurchases
    ? (db.prepare("PRAGMA table_info(marketplace_purchases)").all() as Array<{ name: string }>).some(
        (c) => c.name === "payment_provider"
      )
    : false;

  const razorpayRow = hasPurchases && hasPaymentProviderCol
    ? (db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS volume FROM marketplace_purchases WHERE status = 'completed' AND payment_provider = 'razorpay'").get() as { count: number; volume: number })
    : { count: 0, volume: 0 };

  const simulatedRow = hasPurchases && hasPaymentProviderCol
    ? (db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(amount_cents), 0) AS volume FROM marketplace_purchases WHERE status = 'completed' AND payment_provider = 'simulated'").get() as { count: number; volume: number })
    : purchasesRow;

  const freeClaimsRow = hasPurchases && hasPaymentProviderCol
    ? (db.prepare("SELECT COUNT(*) AS count FROM marketplace_purchases WHERE status = 'completed' AND payment_provider = 'free'").get() as { count: number })
    : { count: 0 };

  return c.json({
    stats: {
      total_users: totalUsers,
      total_sellers: totalSellers,
      total_admins: totalAdmins,
      pending_applications: pendingApps,
      total_listings: totalListings,
      published_listings: publishedListings,
      total_purchases: purchasesRow.count,
      total_volume_cents: purchasesRow.volume,
      razorpay_purchases: razorpayRow.count,
      razorpay_revenue_paise: razorpayRow.volume,
      simulated_purchases: simulatedRow.count,
      simulated_volume_paise: simulatedRow.volume,
      free_claims: freeClaimsRow.count,
    }
  });
});

// Admin: view all registered users.
authRouter.get("/admin/users", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required." }, 403);
  }

  const search = c.req.query("q")?.trim() ?? "";
  const escapedSearch = `%${escapeLike(search)}%`;
  const users = db.prepare(`
    SELECT id, email, role, created_at
    FROM users
    WHERE (? = '' OR email LIKE ? ESCAPE '\\')
    ORDER BY created_at DESC
    LIMIT 200
  `).all(search, escapedSearch);

  return c.json({ users });
});

// Admin: update a user's role with protection against self-demotion.
authRouter.patch("/admin/users/:id/role", async (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required." }, 403);
  }

  const targetId = Number(c.req.param("id"));
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return c.json({ error: "Invalid user ID." }, 400);
  }

  if (user.id === targetId) {
    return c.json({ error: "For security, you cannot alter your own admin role." }, 400);
  }

  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Please send valid JSON." }, 400);
  }

  const role = body && typeof body === "object" ? (body as Record<string, unknown>).role : undefined;
  if (role !== "user" && role !== "seller" && role !== "admin") {
    return c.json({ error: "Role must be 'user', 'seller', or 'admin'." }, 400);
  }

  const target = db.prepare("SELECT id, email, role FROM users WHERE id = ?").get(targetId) as { id: number; email: string; role: string } | undefined;
  if (!target) {
    return c.json({ error: "User not found." }, 404);
  }

  const now = Math.floor(Date.now() / 1000);
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, targetId);

    // If demoted to standard user, unpublish any active marketplace listings and
    // reset an 'approved' application to 'rejected' so they can cleanly re-apply if desired.
    if (role === "user" && target.role !== "user") {
      if (tableExists("marketplace_listings")) {
        db.prepare(`
          UPDATE marketplace_listings
          SET status = 'draft', updated_at = ?
          WHERE seller_id = ? AND status = 'active'
        `).run(now, targetId);
      }
      db.prepare(`
        UPDATE seller_applications
        SET status = 'rejected', reviewed_at = ?
        WHERE user_id = ? AND status = 'approved'
      `).run(now, targetId);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return c.json({ success: true, message: `User role updated to ${role}.` });
});

export function requireUser(token: string | undefined): User | null {
  return findUserForToken(token);
}
export function getUserFromCookieHeader(header: string | undefined): User | null {
  return findUserForToken(readCookie(header));
}
export function requireAdmin(token: string | undefined): User | null {
  const user = findUserForToken(token);
  return user?.role === "admin" ? user : null;
}

export function requireSeller(token: string | undefined): User | null {
  const user = findUserForToken(token);
  return user?.role === "seller" || user?.role === "admin" ? user : null;
}

export interface DownloadRecord {
  userId: number;
  assetId: string;
  assetTitle: string;
  provider?: string;
  assetType?: string;
  format?: string;
  resolution?: string;
  downloadType: "redirect" | "zip";
}

/** Insert a download record and return its id. */
export function recordDownload(rec: DownloadRecord): number {
  const result = db.prepare(`
    INSERT INTO asset_downloads
      (user_id, asset_id, asset_title, provider, asset_type, format, resolution, download_type, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rec.userId,
    rec.assetId,
    rec.assetTitle,
    rec.provider ?? null,
    rec.assetType ?? null,
    rec.format ?? null,
    rec.resolution ?? null,
    rec.downloadType,
    Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

// User: get own download history
authRouter.get("/my-downloads", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user) return c.json({ error: "Please log in first." }, 401);

  const limit = Math.min(Number(c.req.query("limit") ?? 50), 200);
  const offset = Math.max(Number(c.req.query("offset") ?? 0), 0);

  const downloads = db.prepare(`
    SELECT id, asset_id, asset_title, provider, asset_type, format, resolution, download_type, created_at
    FROM asset_downloads
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT ? OFFSET ?
  `).all(user.id, limit, offset);

  const total = (db.prepare("SELECT COUNT(*) AS count FROM asset_downloads WHERE user_id = ?")
    .get(user.id) as { count: number }).count;

  return c.json({ downloads, total, limit, offset });
});

// Admin: get all download records across all users
authRouter.get("/admin/downloads", (c) => {
  const user = findUserForToken(readCookie(c.req.header("cookie")));
  if (!user || user.role !== "admin") {
    return c.json({ error: "Admin access required." }, 403);
  }

  const limit = Math.min(Number(c.req.query("limit") ?? 100), 500);
  const offset = Math.max(Number(c.req.query("offset") ?? 0), 0);
  const q = c.req.query("q")?.trim() ?? "";
  const escapedQ = `%${escapeLike(q)}%`;
  const provider = c.req.query("provider")?.trim() ?? "";

  const downloads = db.prepare(`
    SELECT
      asset_downloads.id,
      asset_downloads.asset_id,
      asset_downloads.asset_title,
      asset_downloads.provider,
      asset_downloads.asset_type,
      asset_downloads.format,
      asset_downloads.resolution,
      asset_downloads.download_type,
      asset_downloads.created_at,
      users.email AS user_email
    FROM asset_downloads
    JOIN users ON users.id = asset_downloads.user_id
    WHERE (? = '' OR users.email LIKE ? ESCAPE '\\' OR asset_downloads.asset_title LIKE ? ESCAPE '\\')
      AND (? = '' OR asset_downloads.provider = ?)
    ORDER BY asset_downloads.created_at DESC
    LIMIT ? OFFSET ?
  `).all(q, escapedQ, escapedQ, provider, provider, limit, offset);

  const total = (db.prepare(`
    SELECT COUNT(*) AS count
    FROM asset_downloads
    JOIN users ON users.id = asset_downloads.user_id
    WHERE (? = '' OR users.email LIKE ? ESCAPE '\\' OR asset_downloads.asset_title LIKE ? ESCAPE '\\')
      AND (? = '' OR asset_downloads.provider = ?)
  `).get(q, escapedQ, escapedQ, provider, provider) as { count: number }).count;

  return c.json({ downloads, total, limit, offset });
});