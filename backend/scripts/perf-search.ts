/**
 * Search performance run (implementation plan §7, FR-SRC-08): seeds 20,000 approved providers and
 * 1,000,000 plots into a scratch database, then times the real search code.
 *
 *   npm run perf:search -w backend               # create or reuse the scratch database, then measure
 *   npm run perf:search -w backend -- --reseed   # drop and rebuild it first
 *
 * The scratch database is PERF_DATABASE_URL, or the test database's name with `_perf` instead of
 * `_test`. Its name must end in `_perf`; the script refuses anything else, so it can never touch the
 * development or test data. Sizes: PERF_PROVIDERS, PERF_PLOTS, PERF_SAMPLES.
 *
 * It reports:
 *  - server time of the search service (eligibility SQL, pricing, ranking, names, photos) per call,
 *    for random plots across the state: p50 / p95 / max;
 *  - the same through HTTP (authentication, validation, JSON) for one signed-in farmer;
 *  - the map search for a bounding box around the plot;
 *  - the response size and an estimate on Chrome's "Slow 3G" and "Fast 3G" profiles
 *    (RTT + bytes / bandwidth, uncompressed);
 *  - EXPLAIN ANALYZE of the coverage step, checking that the providers GIST index is used.
 */
import { execFileSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { config } from "dotenv";
import pg from "pg";
import { getTestDatabaseUrl } from "../src/config/database-url.js";

config({ quiet: true });
const PROVIDERS = Number(process.env.PERF_PROVIDERS ?? 20_000);
const PLOTS = Number(process.env.PERF_PLOTS ?? 1_000_000);
const SAMPLES = Number(process.env.PERF_SAMPLES ?? 300);
const PLOTS_PER_FARMER = 4;
const TARGET_P95_MS = 3_000;
/** Telangana's bounding box, roughly. */
const BOX = { south: 15.85, north: 19.9, west: 77.25, east: 81.3 };
const PASSWORD = "perf horse battery staple";

function perfUrl() {
  const url = new URL(
    process.env.PERF_DATABASE_URL ?? getTestDatabaseUrl().replace(/_test(\?|$)/, "_perf$1"),
  );
  const name = decodeURIComponent(url.pathname.slice(1));
  if (!name.endsWith("_perf"))
    throw new Error("The performance database name must end in _perf (got " + name + ").");
  return {
    url: url.toString(),
    name,
    admin: Object.assign(new URL(url), { pathname: "/postgres" }),
  };
}

async function ensureDatabase(target: ReturnType<typeof perfUrl>, reseed: boolean) {
  const admin = new pg.Client({ connectionString: target.admin.toString() });
  await admin.connect();
  const quoted = '"' + target.name.replaceAll('"', '""') + '"';
  if (reseed) {
    console.log(`Dropping ${target.name}…`);
    await admin.query(`DROP DATABASE IF EXISTS ${quoted} WITH (FORCE)`);
  }
  const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [target.name]);
  if (exists.rowCount === 0) {
    console.log(`Creating ${target.name}…`);
    await admin.query(`CREATE DATABASE ${quoted}`);
  }
  await admin.end();
}

function migrateAndSeedMasters(url: string) {
  const env = { ...process.env, DATABASE_URL: url, SEED_DEMO_USERS: "false", LOG_LEVEL: "silent" };
  const tool = (path: string, args: string[]) =>
    execFileSync(process.execPath, [resolve("../node_modules", path), ...args], {
      stdio: "inherit",
      env,
    });
  tool("prisma/build/index.js", ["migrate", "deploy"]);
  tool("tsx/dist/cli.mjs", ["prisma/seed.ts"]);
}

const timed = async <T>(label: string, run: () => Promise<T>) => {
  const start = performance.now();
  const result = await run();
  console.log(`  ${label} (${((performance.now() - start) / 1000).toFixed(1)} s)`);
  return result;
};

async function seed(db: pg.Client) {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM providers WHERE provider_no LIKE 'PF%'",
  );
  if (rows[0].n >= PROVIDERS) {
    console.log(`Already seeded (${rows[0].n} providers); use --reseed to rebuild.`);
    return;
  }
  const farmers = Math.ceil(PLOTS / PLOTS_PER_FARMER);
  console.log(`Seeding ${PROVIDERS} providers, ${farmers} farmers and ${PLOTS} plots…`);
  await db.query("SELECT setseed(0.42)");
  await db.query(`
    CREATE TEMP TABLE geo AS
    SELECT v.id AS village_id, v.mandal_id, m.district_id, (row_number() OVER (ORDER BY v.id)) - 1 AS n
    FROM villages v JOIN mandals m ON m.id = v.mandal_id`);
  const places = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM geo")).rows[0].n;
  if (places === 0) throw new Error("No villages: run the master data seed first.");
  const pick = (n: string) => `JOIN geo ON geo.n = (${n}) % ${places}`;
  const lat = `(${BOX.south} + random() * ${BOX.north - BOX.south})::numeric(9,6)`;
  const lng = `(${BOX.west} + random() * ${BOX.east - BOX.west})::numeric(9,6)`;

  await timed("provider accounts", () =>
    db.query(
      `INSERT INTO users (id, username, password_hash, updated_at)
       SELECT gen_random_uuid(), 'perf_p_' || g, 'x', now() FROM generate_series(1, $1) g`,
      [PROVIDERS],
    ),
  );
  await timed("providers", () =>
    db.query(`
      INSERT INTO providers (id, provider_no, user_id, type, name, contact_person, mobile,
        address_line, district_id, mandal_id, village_id, base_latitude, base_longitude,
        coverage_mode, coverage_radius_km, status, approved_at, updated_at)
      SELECT gen_random_uuid(), 'PF' || lpad(u.n::text, 8, '0'), u.id,
        (ARRAY['INDIVIDUAL','FPO','CHC','AGENCY'])[1 + u.n % 4]::"ProviderType",
        'Perf provider ' || u.n, 'Rama Rao', '9' || lpad((u.n * 7919 % 1000000000)::text, 9, '0'),
        'Main road', geo.district_id, geo.mandal_id, geo.village_id, ${lat}, ${lng},
        CASE WHEN u.n % 10 = 0 THEN 'AREAS' ELSE 'RADIUS' END::"CoverageMode",
        CASE WHEN u.n % 10 = 0 THEN NULL ELSE 10 + u.n % 41 END,
        'APPROVED', now(), now()
      FROM (SELECT id, substring(username FROM 8)::int AS n FROM users WHERE username LIKE 'perf\\_p\\_%') u
      ${pick("u.n")}`),
  );
  await db.query(`
    INSERT INTO user_roles (user_id, role_id)
    SELECT u.id, r.id FROM users u, roles r WHERE u.username LIKE 'perf\\_p\\_%' AND r.code = 'PROVIDER'`);
  await timed("working hours and coverage areas", async () => {
    await db.query(`
      INSERT INTO provider_working_hours (provider_id, weekday, start_minute, end_minute)
      SELECT p.id, d, 360, 1080 FROM providers p CROSS JOIN generate_series(1, 7) d
      WHERE p.provider_no LIKE 'PF%' AND NOT (d = 7 AND abs(hashtext(p.id::text)) % 10 = 0)`);
    await db.query(`
      INSERT INTO provider_coverage_areas (id, provider_id, mandal_id)
      SELECT gen_random_uuid(), p.id, p.mandal_id FROM providers p
      WHERE p.provider_no LIKE 'PF%' AND p.coverage_mode = 'AREAS'`);
  });
  await timed("equipment, units and services", async () => {
    // 1-3 machines per provider, each with 1-2 units and 1-3 operations (most offer ploughing).
    await db.query(`
      INSERT INTO equipment (id, provider_id, category_id, make, model, year, updated_at)
      SELECT gen_random_uuid(), p.id, c.ids[1 + (k + abs(hashtext(p.id::text))) % array_length(c.ids, 1)],
        'Mahindra', '575 DI', 2015 + k, now()
      FROM providers p
      CROSS JOIN (SELECT array_agg(id ORDER BY code) AS ids FROM service_categories WHERE is_active) c
      CROSS JOIN LATERAL generate_series(1, 1 + abs(hashtext(p.id::text || 'e')) % 3) k
      WHERE p.provider_no LIKE 'PF%'`);
    await db.query(`
      INSERT INTO equipment_units (id, equipment_id, unit_label)
      SELECT gen_random_uuid(), e.id, 'Unit ' || k FROM equipment e
      JOIN providers p ON p.id = e.provider_id AND p.provider_no LIKE 'PF%'
      CROSS JOIN LATERAL generate_series(1, 1 + abs(hashtext(e.id::text)) % 2) k`);
    await db.query(`
      INSERT INTO equipment_services (id, equipment_id, operation_id, pricing_basis, rate_paise,
        work_rate_acres_per_hour, updated_at)
      SELECT DISTINCT ON (e.id, o.id) gen_random_uuid(), e.id, o.id, 'ACRE', 80000 + abs(hashtext(e.id::text)) % 70000,
        1.0, now()
      FROM equipment e
      JOIN providers p ON p.id = e.provider_id AND p.provider_no LIKE 'PF%'
      CROSS JOIN LATERAL (
        SELECT id FROM operations
        WHERE is_active AND (code = 'PLOUGHING' AND abs(hashtext(e.id::text)) % 10 < 6
          OR abs(hashtext(e.id::text || code)) % 6 = 0)
      ) o`);
    // Some units are blocked on random days in the next two weeks.
    await db.query(`
      INSERT INTO availability_blocks (id, equipment_unit_id, starts_at, ends_at, reason, created_by_id)
      SELECT gen_random_uuid(), u.id, d, d + interval '1 day', 'Servicing', p.user_id
      FROM equipment_units u
      JOIN equipment e ON e.id = u.equipment_id
      JOIN providers p ON p.id = e.provider_id AND p.provider_no LIKE 'PF%'
      CROSS JOIN LATERAL (SELECT date_trunc('day', now()) + (abs(hashtext(u.id::text)) % 14) * interval '1 day' AS d) x
      WHERE abs(hashtext(u.id::text || 'b')) % 5 = 0`);
    await db.query(`
      INSERT INTO provider_booking_stats (provider_id, accepted, completed)
      SELECT id, abs(hashtext(id::text)) % 40, abs(hashtext(id::text)) % 30 FROM providers
      WHERE provider_no LIKE 'PF%' AND abs(hashtext(id::text)) % 2 = 0`);
  });
  await timed("farmer accounts", () =>
    db.query(
      `INSERT INTO users (id, username, password_hash, updated_at)
       SELECT gen_random_uuid(), 'perf_f_' || g, 'x', now() FROM generate_series(1, $1) g`,
      [farmers],
    ),
  );
  await timed("farmers", async () => {
    await db.query(`
      INSERT INTO farmers (id, user_id, full_name, relation_type, relative_name, gender,
        district_id, mandal_id, village_id, updated_at)
      SELECT gen_random_uuid(), u.id, 'Perf farmer ' || u.n, 'FATHER', 'Suresh', 'MALE',
        geo.district_id, geo.mandal_id, geo.village_id, now()
      FROM (SELECT id, substring(username FROM 8)::int AS n FROM users WHERE username LIKE 'perf\\_f\\_%') u
      ${pick("u.n")}`);
    await db.query(`
      INSERT INTO user_roles (user_id, role_id)
      SELECT u.id, r.id FROM users u, roles r WHERE u.username LIKE 'perf\\_f\\_%' AND r.code = 'FARMER'`);
  });
  await timed(`${PLOTS} plots`, () =>
    db.query(
      `INSERT INTO farmer_plots (id, farmer_id, survey_no, extent_acres, village_id, latitude, longitude, updated_at)
       SELECT gen_random_uuid(), f.id, k || '/' || f.n, (0.5 + random() * 9.5)::numeric(10,2), f.village_id,
         ${lat}, ${lng}, now()
       FROM (SELECT id, village_id, row_number() OVER (ORDER BY id) AS n FROM farmers
             WHERE full_name LIKE 'Perf farmer %') f
       CROSS JOIN generate_series(1, $1) k
       LIMIT $2`,
      [PLOTS_PER_FARMER, PLOTS],
    ),
  );
  await timed("ANALYZE", () => db.query("ANALYZE"));
}

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
function report(label: string, ms: number[]) {
  const sorted = [...ms].sort((a, b) => a - b);
  const line = (p: string, v: number) => `${p} ${v.toFixed(0).padStart(5)} ms`;
  console.log(
    `  ${label.padEnd(34)} ${line("p50", percentile(sorted, 50))}  ${line("p95", percentile(sorted, 95))}  ${line("max", sorted.at(-1)!)}  (n=${ms.length})`,
  );
  return percentile(sorted, 95);
}
/** Chrome DevTools presets: Slow 3G 400 kbit/s, 2,000 ms RTT; Fast 3G 1.44 Mbit/s, 562.5 ms RTT. */
const over3g = (bytes: number) => ({
  slow: 2000 + (bytes * 8) / 400,
  fast: 562.5 + (bytes * 8) / 1440,
});

async function measure(url: string) {
  // The app reads its configuration at import time: point it at the scratch database first.
  process.env.DATABASE_URL = url;
  process.env.LOG_LEVEL = "silent";
  process.env.SCHEDULER_ENABLED = "false";
  process.env.PAYMENT_GATEWAY = "fake";
  const { database } = await import("../src/config/database.js");
  const { search, searchMap, searchQuerySchema, mapQuerySchema } =
    await import("../src/modules/search/search.service.js");
  const { addDays, istDateKey } = await import("../src/common/time/ist.js");
  const { hashPassword } = await import("../src/utils/password.js");
  const { app } = await import("../src/app.js");
  const request = (await import("supertest")).default;

  const ploughing = await database.operation.findUniqueOrThrow({ where: { code: "PLOUGHING" } });
  const date = addDays(istDateKey(new Date()), 3);
  const samples = await database.$queryRaw<
    { plotId: string; userId: string; lat: number; lng: number }[]
  >`
    SELECT fp.id AS "plotId", f.user_id AS "userId", fp.latitude::float8 AS lat, fp.longitude::float8 AS lng
    FROM farmer_plots fp TABLESAMPLE SYSTEM (1) JOIN farmers f ON f.id = fp.farmer_id
    WHERE f.full_name LIKE 'Perf farmer %' LIMIT ${SAMPLES}`;
  const user = (id: string) =>
    ({
      id,
      username: "perf",
      displayName: null,
      roles: ["FARMER"],
      permissions: [],
      preferredLanguage: "en",
      onboarding: {},
      mustChangePassword: false,
      jurisdiction: null,
    }) as Parameters<typeof search>[0];

  console.log(`\nSearch on ${samples.length} random plots (ploughing, ${date}, morning):`);
  const warm = samples.slice(0, 10);
  for (const s of warm)
    await search(
      user(s.userId),
      searchQuerySchema.parse({
        plotId: s.plotId,
        operationId: ploughing.id,
        date,
        slot: "MORNING",
      }),
    );
  const service: number[] = [];
  const results: number[] = [];
  let bytes = 0;
  for (const s of samples) {
    const q = searchQuerySchema.parse({
      plotId: s.plotId,
      operationId: ploughing.id,
      date,
      slot: "MORNING",
    });
    const start = performance.now();
    const result = await search(user(s.userId), q);
    service.push(performance.now() - start);
    results.push(result.total);
    bytes = Math.max(bytes, JSON.stringify(result).length);
  }
  const p95Service = report("search service (server)", service);
  const sortedTotals = [...results].sort((a, b) => a - b);
  console.log(
    `  results per search: median ${percentile(sortedTotals, 50)}, p95 ${percentile(sortedTotals, 95)}, max ${sortedTotals.at(-1)}`,
  );

  const map: number[] = [];
  for (const s of samples.slice(0, 100)) {
    const bbox = [s.lng - 0.4, s.lat - 0.3, s.lng + 0.4, s.lat + 0.3].map((v) => v.toFixed(4));
    const q = mapQuerySchema.parse({
      plotId: s.plotId,
      operationId: ploughing.id,
      date,
      slot: "MORNING",
      bbox: bbox.join(","),
    });
    const start = performance.now();
    await searchMap(user(s.userId), q);
    map.push(performance.now() - start);
  }
  report("map search (server, ~90×65 km box)", map);

  // End to end through HTTP for one farmer: sign-in once, then search each of their plots.
  const farmer = samples[0];
  await database.user.update({
    where: { id: farmer.userId },
    data: { passwordHash: await hashPassword(PASSWORD) },
  });
  const login = await request(app)
    .post("/api/v1/auth/login")
    .set("X-CSRF-Protection", "1")
    .send({
      username: (await database.user.findUniqueOrThrow({ where: { id: farmer.userId } })).username,
      password: PASSWORD,
    });
  const token = login.body?.data?.accessToken as string | undefined;
  let p95Http = Number.NaN;
  if (!token) console.log(`  HTTP: sign-in failed (${login.status}); skipped`);
  else {
    const plots = await database.farmerPlot.findMany({
      where: { farmer: { userId: farmer.userId } },
      select: { id: true },
    });
    const http: number[] = [];
    let largest = 0;
    for (let i = 0; i < 40; i++) {
      const plotId = plots[i % plots.length].id;
      const start = performance.now();
      const res = await request(app)
        .get("/api/v1/search/services")
        .query({ plotId, operationId: ploughing.id, date, slot: "MORNING" })
        .set("Authorization", "Bearer " + token);
      http.push(performance.now() - start);
      if (res.status !== 200) throw new Error("HTTP search failed: " + res.status);
      largest = Math.max(largest, res.text.length);
    }
    p95Http = report("GET /search/services (HTTP)", http);
    bytes = Math.max(bytes, largest);
  }
  const network = over3g(bytes);
  console.log(
    `\nLargest first page: ${(bytes / 1024).toFixed(1)} KiB uncompressed.` +
      ` Transfer estimate: Slow 3G ${network.slow.toFixed(0)} ms, Fast 3G ${network.fast.toFixed(0)} ms.`,
  );
  const worstServer = Number.isNaN(p95Http) ? p95Service : Math.max(p95Service, p95Http);
  for (const [profile, ms] of [
    ["Fast 3G", network.fast],
    ["Slow 3G", network.slow],
  ] as const) {
    const total = worstServer + ms;
    console.log(
      `  p95 end-to-end on ${profile}: ~${total.toFixed(0)} ms ${total <= TARGET_P95_MS ? "✓" : "✗"} (target ${TARGET_P95_MS} ms)`,
    );
  }

  // The coverage step must use the GIST index on providers.location.
  const plan = await database.$queryRawUnsafe<{ "QUERY PLAN": string }[]>(
    `EXPLAIN (ANALYZE, BUFFERS)
     WITH plot AS (SELECT location FROM farmer_plots WHERE id = '${farmer.plotId}')
     SELECT p.id FROM providers p, plot
     WHERE p.status = 'APPROVED' AND p.coverage_mode = 'RADIUS'
       AND ST_DWithin(p.location, plot.location, 100000)
       AND ST_DWithin(p.location, plot.location, p.coverage_radius_km * 1000)`,
  );
  const text = plan.map((r) => r["QUERY PLAN"]).join("\n");
  console.log("\nEXPLAIN ANALYZE (coverage step):\n" + text);
  const usesGist = text.includes("providers_location_gist");
  console.log(`\nGIST index used: ${usesGist ? "yes ✓" : "NO ✗"}`);
  await database.$disconnect();
  return { p95Service, p95Http, usesGist };
}

const target = perfUrl();
const reseed = process.argv.includes("--reseed");
await ensureDatabase(target, reseed);
migrateAndSeedMasters(target.url);
const db = new pg.Client({ connectionString: target.url });
await db.connect();
await seed(db);
await db.end();
const outcome = await measure(target.url);
process.exit(outcome.usesGist && outcome.p95Service <= TARGET_P95_MS ? 0 : 1);
