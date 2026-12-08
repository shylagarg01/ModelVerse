// Runs in each Vitest worker before test modules (and src/api/auth.ts) are imported,
// ensuring tests never read or modify the project's data/modelverse-auth.sqlite file.
const configured = process.env.AUTH_DB_PATH;
if (!configured || configured === "data/modelverse-auth.sqlite") {
  process.env.AUTH_DB_PATH = ":memory:";
}
