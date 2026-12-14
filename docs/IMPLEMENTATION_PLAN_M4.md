# Milestone 4 implementation plan: discovery, booking, payments, scheduling and completion

Status: **approved for planning, not yet implemented.** Covers SRS §3.4 (FR-SRC), §3.5 (FR-BKG), §3.6 (FR-ACC), §3.7 (FR-SCH) and a reduced completion flow (P5), plus the admin configuration they need.

## 0. Locked decisions

| #   | Decision                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | Payment modes: `ONLINE_ADVANCE` (advance % paid online through Razorpay to confirm; balance online or cash) and `CASH_ON_COMPLETION` (cash on delivery: nothing online, goes straight to `CONFIRMED`). |
| D2  | P5 (completion) is in scope: start job, submit actuals, farmer confirms, final bill, balance online or cash, close. OTP, GPS, offline sync and photos stay in SRS §3.8 and replace P5's guards later.  |
| D3  | Cancellation tiers 100% (≥24h before slot) / 50% (6–24h) / 0% (<6h), editable and versioned in the admin panel.                                                                                        |
| D4  | Maps: MapLibre GL JS with OpenFreeMap tiles; spatial queries in PostGIS.                                                                                                                               |
| D5  | Payment confirmation by server-side verify plus polling. No webhook in this milestone.                                                                                                                 |
| D6  | `DISPUTED` is a parked, read-only state until grievances (SRS §3.10) are built. Officers can see it.                                                                                                   |
| D7  | Add a Booking settings admin tab, a farmer payment history page and a provider earnings page.                                                                                                          |
| D8  | Notifications are in-app only (bell in the top bar). No SMS or push in this milestone; one `notify()` seam lets them plug in later.                                                                    |
| D9  | No new shared workspace. The server is authoritative; every booking response carries `allowedActions[]`, and the browser never re-implements the state machine or pricing.                             |
| D10 | No pg-boss. Timers run in an in-process scheduler with a database lease, `FOR UPDATE SKIP LOCKED` and guarded updates, and deadlines are also checked lazily inside each action.                       |

## 1. Scope

| Requirement                                | Delivered in | Notes                                                                                                                         |
| ------------------------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| FR-SRC-01..08                              | P1           | Map view included (D4). Rating filter and weight exist but ratings arrive with SRS §3.10, so the rating weight defaults to 0. |
| FR-BKG-01..07                              | P2           | Assisted booking by a field agent is not included.                                                                            |
| FR-ACC-01                                  | P0, P2       | In-app notification and bell only (D8).                                                                                       |
| FR-ACC-02..04                              | P2           |                                                                                                                               |
| FR-ACC-05                                  | P3           | Razorpay (D1, D5).                                                                                                            |
| FR-SCH-01..06                              | P4           | FR-SCH-07 (weather) is excluded (optional).                                                                                   |
| FR-EXE-04/05/06/07 (reduced)               | P5           | No OTP, GPS or photos. Auto-complete built, off by default.                                                                   |
| FR-PAY-02/03/06/07 (partial)               | P3, P5       | No ledger, settlements, reconciliation or PDF receipts.                                                                       |
| FR-ADM-02 (partial), FR-ADM-05 (read-only) | P0, P5       | Cancellation rules and booking settings; read-only booking monitor.                                                           |

Out of scope: SMS and push, webhooks, settlements and payouts, ledger, invoices and GST, grievances and dispute resolution, reviews and ratings, OTP-based execution, offline operator app, weather, call masking.

## 2. Prerequisites and environment

**Already verified on 2026-12-03:** PostgreSQL 18.6 on `localhost:5432`; PostGIS 3.7.0 installed in both `mana_yantram` and `mana_yantram_test`; `btree_gist` 1.8 available (the migration creates it); the `postgres` role is a superuser.

**To fix before P0 (owner: you):**

1. `backend/.env`: `DATABASE_URL` points at **`mana_yantram_test`**, the same database as `DB_TEST_NAME`. `DATABASE_URL` takes precedence over the `DB_*` variables, so the dev server writes into the test database, and the test runner's safety check refuses to run. Point it at `mana_yantram`, or delete the line so it is built from `DB_*`.
2. `backend/.env`: the password inside `DATABASE_URL` contains an unescaped `@`. Percent-encode it as `%40`, or rely on `DB_PASSWORD`, which the app encodes itself.
3. Add `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` (test keys) to `backend/.env` only. The secret was pasted into a chat; rotate it before go-live and keep live keys in a secret store.

**Done by the implementation:**

- Migration uses `CREATE EXTENSION IF NOT EXISTS postgis` and `btree_gist`. Production DBAs must pre-create both (PostGIS is not a trusted extension). Record in the deployment notes.
- `docker-compose.yml`: switch `postgres:18` to a PostGIS image for PG18 (tag checked at implementation time).
- New env vars, validated in `config/env.ts`: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `PAYMENT_GATEWAY` (`razorpay` | `fake`; tests and E2E use `fake`), `SCHEDULER_ENABLED` (default true, false in tests). Frontend: `VITE_MAP_STYLE_URL` (default OpenFreeMap `liberty` style).
- Production CSP (documented for the web server): `script-src` and `frame-src` for Razorpay Checkout; `connect-src` for the tile host; `worker-src blob:` for MapLibre.

## 3. Architecture

### 3.1 Backend modules (new)

```
backend/src/
  common/time/ist.ts               IST helpers (fixed +05:30), slot → window, date keys
  common/money.ts                  paise helpers, half-up rounding, round-up for advances
  middleware/idempotency.ts        Idempotency-Key handling
  utils/pg-errors.ts               exclusion (23P01) and check-violation helpers beside uniqueConstraint()
  jobs/scheduler.ts                lease-based task runner + registry
  jobs/tasks/*.ts                  expire-requests, payment-timeouts, poll-payments, poll-refunds,
                                   reminders, expire-reschedules, auto-complete, purge
  modules/settings/                booking settings (read, admin update)
  modules/cancellation-rules/      versioned rules, resolver, admin API
  modules/notifications/           notify(), list, unread count, mark read
  modules/pricing/                 pricing.ts (pure) + estimate endpoint
  modules/search/                  PostGIS eligibility query, ranking, map endpoint, service detail
  modules/bookings/                booking-machine.ts (pure), create/cancel/accept/reject/expire,
                                   timeline, allowedActions, alternatives, completion (P5)
  modules/scheduling/              assignments, operator assign, unit swap, calendar, reschedule
  modules/payments/                gateway port, razorpay + fake adapters, orders, verify, refunds,
                                   cash recording, history, earnings
  modules/admin-bookings/          read-only scoped list and detail
```

Conventions carried over from Milestone 3: routes → schema → service per module; `protectCookieOperation` and Zod `validate` on every write; ownership derived from the session; not-yours answers 404; `audit()` on every state change; row locks with `SELECT … FOR UPDATE`; flat sequential queries inside interactive transactions (never `Promise.all` on a transaction client).

### 3.2 Transaction pattern (every booking action)

1. Begin transaction; `SELECT … FROM bookings WHERE id = $1 FOR UPDATE`.
2. Authorize (actor owns the booking in the right role) → else 404.
3. `assertTransition(status, action, actorRole)` from `booking-machine.ts` → else `409 INVALID_STATE`.
4. Check the deadline lazily (expired requests cannot be accepted even if the sweeper has not run).
5. Take unit/operator advisory locks in sorted id order (`hashtext('unit:'||id)`, `hashtext('operator:'||id)`), the same key `availability.service` already uses.
6. Write: guarded update with `version` bump, `booking_events` row, `audit()` row, provider stats counters, `notify()` rows.
7. Commit; read back outside the transaction for the response.

Exclusion violations (`23P01`) map to `409 UNIT_NOT_AVAILABLE` or `409 OPERATOR_BUSY`. Optimistic version mismatch maps to `409 CONFLICT_RETRY`.

### 3.3 Scheduler (no pg-boss)

- Table `scheduler_leases(task PK, locked_until, last_started_at, last_finished_at, last_error)`. A tick claims a task with `UPDATE … SET locked_until = now() + ttl WHERE task = $1 AND locked_until < now() RETURNING`, which works with a connection pool (session advisory locks do not).
- Each task processes at most 100 rows per tick, each in its own transaction with `FOR UPDATE SKIP LOCKED` and a guarded `WHERE status = …` update, so a second API instance or a concurrent user action cannot double-apply.
- External calls (Razorpay polling) happen outside transactions; their results are applied through the same idempotent functions the request paths use.
- `/health/ready` reports each task's last finish time and flags a task that has not finished for 5× its interval.
- Disabled in unit tests (`SCHEDULER_ENABLED=false`); tests call task functions directly.

| Task               | Interval | Effect                                                                                       |
| ------------------ | -------- | -------------------------------------------------------------------------------------------- |
| expire-requests    | 1 min    | `REQUESTED` past `accept_deadline` → `EXPIRED`, notify both sides                            |
| payment-timeouts   | 1 min    | `AWAITING_ADVANCE` past `payment_deadline` → final gateway check → `CANCELLED`, release unit |
| poll-payments      | 1 min    | open orders polled at ~1, 2, 5, 10 min, then every 10 min until the deadline                 |
| poll-refunds       | 5 min    | pending refunds polled until processed or failed                                             |
| reminders          | 1 min    | T-1 day 18:00 IST and day-of 06:00 IST, catch-up safe, deduplicated                          |
| expire-reschedules | 5 min    | pending reschedule requests past expiry → `EXPIRED`                                          |
| auto-complete      | 5 min    | only if enabled: `WORK_SUBMITTED` past N hours → `COMPLETED`                                 |
| purge              | 1 h      | read notifications > 90 days, idempotency keys > 48 h                                        |

### 3.4 Idempotency

Required on `POST /bookings`, `POST /payments/orders`, `POST /provider/bookings/:id/accept` and `POST /bookings/:id/cancel`. The middleware inserts `(user_id, key)` first with state `IN_PROGRESS`; a concurrent duplicate gets `409 IDEMPOTENCY_IN_PROGRESS`; a replay returns the stored response; the same key with a different body gets `422 IDEMPOTENCY_KEY_REUSED`. Keys expire after 48 hours. The frontend creates one key per submit intent and reuses it on retry.

### 3.5 Notifications

- `notify(tx, { userId, event, params, entityType, entityId, dedupeKey? })` writes in the same transaction as the state change.
- Rows store an event code and parameters; the browser renders the text through i18next, so language switches re-render old notifications.
- Booking notifications are transactional and always delivered in-app. The farmer's existing `notifyInApp`/`notifySms`/`notifyPush` preferences will govern SMS and push when those channels exist.
- Bell: in `Topbar` for the farmer, provider and operator portals (not the account layout); unread badge; dropdown with keyboard support and `aria-expanded`; "mark all read"; each item links to the booking. The unread count is polled every 30 s and on window focus, not while the tab is hidden.

Event catalogue: `BOOKING_REQUESTED`, `BOOKING_ACCEPTED_PAY_ADVANCE`, `BOOKING_CONFIRMED`, `BOOKING_REJECTED`, `BOOKING_EXPIRED`, `BOOKING_CANCELLED`, `PAYMENT_RECEIVED`, `PAYMENT_TIMEOUT_CANCELLED`, `REFUND_INITIATED`, `REFUND_PROCESSED`, `REFUND_FAILED`, `LATE_PAYMENT_REFUNDED`, `OPERATOR_ASSIGNED`, `RESCHEDULE_REQUESTED`, `RESCHEDULE_ACCEPTED`, `RESCHEDULE_DECLINED`, `RESCHEDULE_EXPIRED`, `REMINDER_DAY_BEFORE`, `REMINDER_DAY_OF`, `JOB_STARTED`, `WORK_SUBMITTED`, `BOOKING_COMPLETED`, `BALANCE_DUE`, `CASH_RECORDED`, `CASH_CONFIRMED`, `DISPUTE_RAISED`.

## 4. Data model

One migration per phase so each phase ships independently. Raw SQL is used where Prisma cannot model (generated geography columns, exclusion constraints, partial unique indexes, CHECKs); `prisma migrate diff` drift for these is expected, as in Milestone 3.

### 4.1 P0 migration `…_m4_foundations`

- Extensions: `postgis`, `btree_gist` (`IF NOT EXISTS`).
- Generated columns: `providers.location` and `farmer_plots.location`, `geography(Point,4326) GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(lng, lat), 4326)::geography) STORED`, each with a GIST index. Latitude and longitude stay the written source of truth, so no existing code changes. Declared in Prisma as optional `Unsupported("geography(Point,4326)")`. **Spike first**; fallback is a trigger-maintained column.
- `notifications`: `id, user_id, event_code, params jsonb, entity_type, entity_id, dedupe_key UNIQUE NULL, read_at, created_at`; index `(user_id, read_at, created_at DESC)`.
- `idempotency_keys`: PK `(user_id, key)`, `endpoint, request_hash, state, response_status, response_body jsonb, created_at`.
- `scheduler_leases` (§3.3).
- `cancellation_rules`: `id, category_id NULL, district_id NULL, tiers jsonb, effective_from, effective_to NULL, supersedes_id NULL, is_active, created_by_id, created_at`. Exclusion constraint: no two active rules with the same scope (`coalesce(category_id, zero-uuid)`, `coalesce(district_id, zero-uuid)`) and overlapping `tstzrange(effective_from, effective_to)`. Seed: the statewide 100/50/0 rule.
- `rejection_reasons`: `code PK, name_en, name_te, is_active, sort_order`, seeded (busy on date, equipment under repair, outside service area, weather, other).
- Booking settings live in `app_settings` under key `booking` (Zod-validated, defaults in §5.1).

### 4.2 P2 migration `…_m4_bookings`

- Enums: `BookingStatus` (`REQUESTED, AWAITING_ADVANCE, CONFIRMED, SCHEDULED, IN_PROGRESS, WORK_SUBMITTED, COMPLETED, CLOSED, DISPUTED, REJECTED, EXPIRED, CANCELLED`); `PaymentStatus` (`NOT_DUE, ADVANCE_DUE, ADVANCE_PAID, BALANCE_DUE, CASH_RECORDED, PAID, REFUND_PENDING, REFUNDED, PARTIALLY_REFUNDED`); `PaymentMode` (`ONLINE_ADVANCE, CASH_ON_COMPLETION`); `Slot` (`MORNING, AFTERNOON, FULL_DAY`); `ChemicalBy` (`FARMER, PROVIDER, NOT_APPLICABLE`). The SRS's `ACCEPTED` state is not stored: acceptance moves directly to `AWAITING_ADVANCE` or `CONFIRMED`, and the event log records the accept.
- `bookings`:
  - Identity: `id`, `booking_no` UNIQUE (`MY-<district LGD>-<YYMMDD IST>-<5-digit seq>`), `version`.
  - Parties and service: `farmer_id`, `provider_id`, `equipment_id`, `equipment_service_id`, `operation_id`, `crop_id`, `plot_id`.
  - Location snapshot: `district_id`, `mandal_id`, `village_id` (from the plot), `plot_latitude`, `plot_longitude`, `plot_location` (generated geography), `distance_m`.
  - Request: `pricing_basis`, `requested_area_acres`, `requested_hours`, `requested_days`, `preferred_date` (date), `slot`, `chemical_by`, `instructions`, `payment_mode_preferred`, `payment_mode`.
  - Money (integer paise): `estimate_paise`, `adjustment_paise`, `chemical_paise`, `confirmed_total_paise`, `advance_paise`, `final_amount_paise`, `paid_online_paise`, `cash_collected_paise`, `refunded_paise`, `cancellation_fee_paise`.
  - Snapshots: `price_snapshot jsonb` (rate card, rules, line items), `cancellation_snapshot jsonb` (resolved tiers).
  - State: `status`, `payment_status`, `accept_deadline`, `payment_deadline`, `reject_reason_code`, `reject_note`, `cancelled_by_role`, `cancel_reason`, `cancelled_at`, `dispute_reason`, `actual_area_acres`, `actual_hours`, `actual_days`, `work_remarks`, `started_at`, `work_submitted_at`, `completed_at`, `closed_at`, timestamps.
  - CHECKs: all money ≥ 0; exactly the quantity column that matches `pricing_basis` is set; `chemical_paise = 0` unless `chemical_by = PROVIDER`.
  - Indexes: `(provider_id, status)`, `(farmer_id, created_at DESC)`, `(district_id, status, preferred_date)`, `(status, accept_deadline)`, `(status, payment_deadline)`, `(preferred_date, status)`.
- `booking_events` (append-only timeline): `id, booking_id, action, from_status, to_status, actor_user_id, actor_role, reason, meta jsonb, created_at`; index `(booking_id, created_at)`.
- `booking_counters`: `(district_id, day) PK, last_seq`, incremented with `INSERT … ON CONFLICT DO UPDATE … RETURNING`.
- `provider_booking_stats`: `provider_id PK, requested, accepted, rejected, expired, cancelled_by_provider, completed`, maintained inside transitions; feeds ranking and "jobs completed".

### 4.3 P3 migration `…_m4_payments`

- `payment_orders`: `id, booking_id, purpose (ADVANCE | BALANCE), amount_paise, gateway, gateway_order_id UNIQUE, status (CREATED | PAID | FAILED | ABANDONED), next_poll_at, poll_count, expires_at, created_at, paid_at`; partial index on `next_poll_at WHERE status = 'CREATED'`.
- `payment_transactions`: `id, payment_order_id, gateway_payment_id UNIQUE, method, amount_paise, status, raw jsonb, captured_at`.
- `refunds`: `id, booking_id, payment_transaction_id, amount_paise, reason (CANCELLATION | PROVIDER_CANCELLED | REJECTED_AFTER_PAYMENT | LATE_PAYMENT | OVERPAID_ADVANCE), rule_snapshot jsonb, gateway_refund_id UNIQUE NULL, status (PENDING | PROCESSED | FAILED), next_poll_at, attempts, last_error`; unique `(payment_transaction_id, reason)`.
- `payment_exceptions`: amount or currency mismatches and unmatched captures, for manual follow-up.

### 4.4 P4 migration `…_m4_scheduling`

- `job_assignments`: `id, booking_id, equipment_unit_id, operator_id NULL, self_operated bool, starts_at, ends_at, status (ACTIVE | RELEASED), released_reason, created_at`.
  - `EXCLUDE USING gist (equipment_unit_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'ACTIVE')`
  - `EXCLUDE USING gist (operator_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'ACTIVE' AND operator_id IS NOT NULL)`
  - A booking can span several working days, so one booking may have several ACTIVE rows (one per day).
- `booking_reschedules`: `id, booking_id, requested_by_role, requested_by_user_id, new_date, new_slot, reason, is_weather, status (PENDING | ACCEPTED | DECLINED | EXPIRED), expires_at, responded_by_user_id, responded_at`; partial unique index `(booking_id) WHERE status = 'PENDING'`.
- Reminder dedupe uses `notifications.dedupe_key` (`reminder:<bookingId>:<kind>:<date>`).

Seeded permissions: `booking.view` (district, state, mandal officers, helpdesk, super admin; scoped by jurisdiction).

## 5. Business rules

### 5.1 Booking settings (`app_settings.booking`, admin-editable, audited)

| Key                                        | Default                                           | Use                                                                                     |
| ------------------------------------------ | ------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `acceptWindowMinutes`                      | 120                                               | FR-ACC-02; capped so the deadline is at least `acceptBeforeSlotMinutes` before the slot |
| `acceptBeforeSlotMinutes`                  | 60                                                |                                                                                         |
| `paymentWindowMinutes`                     | 120                                               | FR-ACC-05                                                                               |
| `advancePct`                               | 30                                                | `ONLINE_ADVANCE`                                                                        |
| `enabledPaymentModes`                      | both                                              | which of D1's modes farmers may choose                                                  |
| `allowCashBalance`                         | true                                              | balance of an online-advance booking may be paid in cash                                |
| `priceTolerancePct`                        | 10                                                | FR-ACC-04 provider adjustment bound                                                     |
| `maxOpenRequestsPerPlotOperationDate`      | 1                                                 | FR-BKG-07                                                                               |
| `minLeadHours` / `maxDaysAhead`            | 12 / 60                                           | bookable date range                                                                     |
| `rescheduleExpiryHours` / `maxReschedules` | 12 / 2                                            | FR-SCH-06                                                                               |
| `actualAreaMaxOverPct`                     | 20                                                | P5 actuals bound                                                                        |
| `autoCompleteHours`                        | null (off)                                        | FR-EXE-07                                                                               |
| `platformFee`                              | `{ pct: 0, chargedTo: "PROVIDER" }`               | department decision pending                                                             |
| `taxPct`                                   | 0                                                 | department decision pending                                                             |
| `rankingWeights`                           | distance 0.4, price 0.3, completion 0.3, rating 0 | FR-SRC-05                                                                               |

Each booking snapshots the values it used, so later edits never change an existing booking.

### 5.2 Cancellation rules (admin-editable, versioned)

- Tiers: `[{ hoursBefore, refundPct }]`, strictly descending `hoursBefore`, `refundPct` 0–100, last tier `hoursBefore = 0`, at most 6 tiers.
- Resolution order: district + category, district, category, statewide. The resolved rule is snapshotted on the booking at creation and shown to the farmer before they book ("Full refund until 24 hours before").
- Applying: hours = slot start − cancellation time; the first tier with `hoursBefore ≤ hours` gives the refund %. Exactly 24 h before gives 100%.
- Fixed rules (not configurable): provider cancellation or rejection after payment refunds 100%; a weather flag (from an accepted weather reschedule request, or set by the provider on cancel) waives the fee; `CASH_ON_COMPLETION` bookings carry no money, so no refund or fee.
- Editing creates a new version with an effective date; the previous version gets `effective_to`. The last active statewide rule cannot be deactivated.

## 6. Pricing engine (`modules/pricing/pricing.ts`, pure)

```
qty            = ACRE → area | HOUR → hours | DAY → days
base           = max(qty × rate, minCharge)                 (half-up to paise)
travel         = NONE → 0 | FLAT → flat | PER_KM → max(0, km − freeKm) × perKm
adjustment     = provider's confirmed change at acceptance (|adjustment| ≤ tolerance × (base + travel))
chemical       = provider-supplied chemical line (only when chemicalBy = PROVIDER)
platformFee    = pct × base, added to the farmer total only when chargedTo = FARMER
tax            = taxPct × taxable lines
total          = base + travel + adjustment + chemical + tax (+ farmer-side fee)
advance        = round_up(total × advancePct / 100)          (ONLINE_ADVANCE only)
final          = same formula with actuals; adjustment and chemical carried unchanged
balance        = final − paidOnline − cashCollected;  negative → refund (OVERPAID_ADVANCE)
```

Returns line items (code, label key, quantity, unit rate, amount) stored in `price_snapshot` and shown in the UI. Distance comes from PostGIS `ST_Distance` (straight line, labelled approximate). Estimate duration: ACRE → area ÷ work rate; HOUR → hours; DAY → days.

## 7. Search and map (P1)

**Eligibility (SQL, `$queryRaw` tagged templates, built on `listableProviderWhere()` semantics):** provider `APPROVED`; equipment `ACTIVE` in the category; service active for the operation; coverage (`RADIUS`: `ST_DWithin(provider.location, point, radius_km × 1000)`; `AREAS`: a coverage row for the plot's village or mandal); working hours on that weekday; at least one `ACTIVE` unit with no overlapping `ACTIVE` assignment and no availability block in the slot window. The slot window is computed in SQL from working hours in `Asia/Kolkata`. Farmers never see their own provider account's services.

**Ranking (TypeScript):** up to 200 eligible candidates are priced with the same engine as booking, filtered by price range, scored as `w_d·(1 − min(d/maxD, 1)) + w_p·(1 − normPrice) + w_c·completionRate + w_r·rating/5`, sorted and paginated (20 per page, at most 10 pages). Sorts: recommended, price, distance, rating.

**Map:** `GET /search/services/map?bbox=…` runs the same pipeline inside the bounding box, returns GeoJSON (at most 500 features, otherwise a count and "zoom in"). Provider points are rounded to about 1 km; exact base locations are never exposed. The browser clusters points. Provider detail draws a `RADIUS` coverage circle from `ST_AsGeoJSON(ST_Buffer(...))` and lists areas for `AREAS` coverage.

**Service detail:** `GET /search/services/:equipmentServiceId` returns provider name, type, village/mandal/district, member since, jobs completed, equipment and photos, rate card, coverage, and the estimate for the given inputs. No mobile number or contact person. **Cross-module change:** the file download policy must let any signed-in farmer read equipment photos of listable providers.

**Frontend:** `MapView` component, lazy-loaded in its own `maplibre` chunk, only when the user opens the map. The list is the default and the fallback when WebGL is missing. Attribution for OpenFreeMap, OpenMapTiles and OpenStreetMap is always visible. **Spike:** Telugu label glyphs in OpenFreeMap fonts; fall back to English labels if missing.

**Performance (FR-SRC-08):** P6 seeds 20,000 providers and 1 million plots into a scratch database and checks P95 ≤ 3 s end-to-end on a throttled 3G profile, and `EXPLAIN ANALYZE` uses the GIST indexes.

## 8. Booking lifecycle

### 8.1 State machine (`booking-machine.ts`)

| From                 | Action         | To                            | Actor                              | Main guards and effects                                                                                                                   |
| -------------------- | -------------- | ----------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| —                    | create         | REQUESTED                     | farmer                             | own plot; eligible service; date within range; slot fits estimate; open-request limit; snapshot price and cancellation rule; deadline set |
| REQUESTED            | accept         | AWAITING_ADVANCE or CONFIRMED | provider                           | before deadline; adjustment within tolerance; reserve unit(s)                                                                             |
| REQUESTED            | reject         | REJECTED                      | provider                           | reason code required                                                                                                                      |
| REQUESTED            | expire         | EXPIRED                       | system                             | deadline passed                                                                                                                           |
| REQUESTED            | cancel         | CANCELLED                     | farmer                             | no fee                                                                                                                                    |
| AWAITING_ADVANCE     | advancePaid    | CONFIRMED                     | system                             | verified capture                                                                                                                          |
| AWAITING_ADVANCE     | paymentTimeout | CANCELLED                     | system                             | final gateway check first; release units                                                                                                  |
| AWAITING_ADVANCE     | cancel         | CANCELLED                     | farmer or provider                 | release units; a late capture is refunded                                                                                                 |
| CONFIRMED            | assign         | SCHEDULED                     | provider                           | operator active, owns the equipment, free; or self-operated                                                                               |
| CONFIRMED, SCHEDULED | cancel         | CANCELLED                     | farmer (tiered) or provider (100%) | release units; refund per §5.2                                                                                                            |
| SCHEDULED            | reassign       | SCHEDULED                     | provider                           | operator or unit swap                                                                                                                     |
| SCHEDULED            | start          | IN_PROGRESS                   | assigned operator or provider      | not before the booked date                                                                                                                |
| IN_PROGRESS          | submitWork     | WORK_SUBMITTED                | assigned operator or provider      | actuals within bounds; final bill computed                                                                                                |
| WORK_SUBMITTED       | confirm        | COMPLETED                     | farmer                             | sets payment status to BALANCE_DUE, PAID or REFUND_PENDING                                                                                |
| WORK_SUBMITTED       | autoComplete   | COMPLETED                     | system                             | only if enabled                                                                                                                           |
| WORK_SUBMITTED       | dispute        | DISPUTED                      | farmer                             | reason required; parked read-only (D6)                                                                                                    |
| COMPLETED            | close          | CLOSED                        | system                             | when the payment status reaches PAID, REFUNDED or PARTIALLY_REFUNDED with nothing due                                                     |

Reschedule (§10) changes date and slot without changing status. `allowedActions` is computed from this table plus the actor's role and ownership. Dashboard buckets follow SRS §12.1.

### 8.2 Rules worth stating

- The provider sees village, distance, crop, area and instructions on a request. The exact plot pin and the Google Maps link appear only from `CONFIRMED`, for the provider and the assigned operator.
- Individual providers often operate their own machine, so assignment allows "self-operated" (no operator user).
- Acceptance deadline: `min(created + acceptWindow, slotStart − acceptBeforeSlot)`; requests whose computed deadline is already past are refused at creation.
- Unit reservation length: the slot window; if the estimate exceeds a full working day, consecutive working days are reserved (one assignment row per day) and shown to the farmer before booking.
- `GET /bookings/:id/alternatives` (after rejection or expiry) re-runs search with the same inputs, excluding that provider.

## 9. Payments (P3)

- `PaymentGateway` port: `createOrder`, `fetchOrderPayments`, `fetchPayment`, `refund`, `fetchRefund`, `verifyCheckoutSignature`. Adapters: `RazorpayAdapter` (official SDK) and `FakeGateway` (tests and E2E).
- `POST /payments/orders {bookingId, purpose}` (idempotent): amount computed by the server; INR; receipt = booking number; notes carry ids only. Reuses an open order for the same booking and purpose instead of creating a second one. Returns `{ orderId, keyId, amountPaise, currency }`.
- Browser loads Razorpay Checkout only on the pay screen. On success it calls `POST /payments/orders/:id/verify {razorpayPaymentId, razorpaySignature}`. The server checks the HMAC, then fetches the payment from Razorpay and checks order id, amount, currency and captured status before applying it.
- `applyCapturedPayment()` is the single idempotent entry used by verify, the poller and a future webhook. It inserts the transaction (unique gateway payment id), updates the order and booking, notifies, and is safe to call any number of times.
- If the booking is no longer payable (cancelled, expired, timed out), a captured payment is refunded in full with reason `LATE_PAYMENT`.
- Amount or currency mismatch → `payment_exceptions` row, booking unchanged, error logged.
- After checkout closes without success the page polls `GET /payments/orders/:id/status` for about 60 s and then shows "payment pending"; the scheduler keeps polling.
- Refunds: created inside the cancelling transaction as `PENDING`, sent to Razorpay after commit, and polled until processed or failed. A failed refund stays visible and retryable and is logged at error level.
- Before go-live, add the Razorpay webhook as a thin route over `applyCapturedPayment()` and the refund updater.

## 10. Scheduling (P4)

- **Calendar:** `GET /provider/calendar?from&to&unitId` returns assignments and availability blocks for at most 31 days. UI: week grid and day list with a unit filter, built without a calendar library.
- **Assign:** `POST /provider/bookings/:id/assign {operatorId | selfOperated, unitId?}` sets the operator on every active assignment of the booking; the operator exclusion constraint prevents double booking.
- **Unit swap:** the old and new unit are locked in sorted order; old rows released and new rows created in one transaction.
- **Availability blocks:** `createBlock` must now refuse blocks that overlap an `ACTIVE` assignment (`409 BLOCK_CONFLICTS_BOOKING`).
- **Reminders:** T-1 day 18:00 IST and day-of 06:00 IST to farmer and operator (or provider when self-operated).
- **Reschedule:** either side requests a new date and slot (one pending request at a time, at most `maxReschedules` accepted, expires after `rescheduleExpiryHours`). On acceptance the new period is reserved and the old one released atomically; if the new period is no longer free the request answers `409` and stays pending. A weather flag marks fee waiver for a later cancellation.
- **Navigation:** `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>` (no API key).
- **Operator portal:** assigned jobs list and job detail.

**As built (P4), where it adds to or differs from the above:**

- `GET /provider/bookings/:id/assign-options` lists the machine's units and the provider's eligible operators, each marked free or busy for this booking's windows; the assign dialog uses it.
- An operator must be `ACTIVE`, have an active account, belong to the provider and be linked to the machine (`operator_equipment`). Assigning takes an advisory lock per operator (`operator:<id>`) as well as the unit locks.
- Accepting a reschedule keeps the unit if it is free at the new time (otherwise any free unit of the machine) and keeps the operator if they are free. If the operator is busy at the new time, the booking moves without them and a `SCHEDULED` booking goes back to `CONFIRMED`, so the provider assigns again. The requester's `RESCHEDULE_ACCEPTED` notification carries `operatorReleased`.
- Reschedule statuses add `WITHDRAWN`: a cancellation withdraws a pending request in the same transaction. The request row also stores the date and slot it moves from. A request expires at the earliest of `rescheduleExpiryHours`, the current slot start and the new slot start.
- Reminders: the day-of reminder is due at 06:00 IST, or one hour before the start if work begins earlier. The dedupe key also includes the recipient (`reminder:<booking>:<kind>:<date>:<userId>`), because `dedupe_key` is unique per notification row.
- Deactivating an operator, a unit or a machine that still has `ACTIVE` assignments ending in the future is refused (`409 OPERATOR_HAS_JOBS`, `UNIT_HAS_BOOKINGS`, `EQUIPMENT_HAS_BOOKINGS`).

## 11. Completion (P5)

- `POST /bookings/:id/start` (operator or provider), `POST /bookings/:id/submit-work {actualArea | actualHours | actualDays, remarks}` → final bill shown to the farmer.
- Farmer: `POST /bookings/:id/confirm-completion` or `POST /bookings/:id/dispute {reason}`.
- Balance: online (`purpose = BALANCE` order, same verify and poll path) or cash. Cash: provider `POST /provider/bookings/:id/cash-received {amountPaise}` → `CASH_RECORDED`; farmer `POST /bookings/:id/confirm-cash` → `PAID`, or disputes. Over-paid advance → automatic refund (`OVERPAID_ADVANCE`).
- `CLOSED` once nothing is due.
- Farmer payment history: `GET /payments/history` (orders, payments, refunds, cash).
- Provider earnings: `GET /provider/earnings?from&to` per completed job: gross, platform fee, net, online versus cash, refunds. No settlement state (out of scope).
- Admin read-only booking monitor: `GET /admin/bookings` (status, district, date filters, jurisdiction-scoped) and `GET /admin/bookings/:id` with timeline. Disputed bookings are visible here.

**As built (P5), where it adds to or differs from the above:**

- Start and submit-work sit under the role routers rather than `/bookings/:id/…`: the provider uses `POST /provider/bookings/:id/start` and `/submit-work`; the assigned operator uses `POST /operator/jobs/:id/start` and `/submit-work`. All completion writes take an `Idempotency-Key` and return the caller's view of the booking.
- A job can be started from 00:00 IST on the booked day (`409 TOO_EARLY_TO_START` before; views drop `start` from `allowedActions` until then). Starting withdraws any pending reschedule request.
- The actual is given in the booking's pricing unit only, at most `actualAreaMaxOverPct` above what was booked (for every basis, not only acres). The final bill is priced from the booking's snapshot: the same rate card, distance, rules, agreed adjustment and chemical cost. It is stored in the snapshot as `finalPrice` and `finalQuantity`, and in `final_amount_paise`.
- Balance = final − (paid online − refunds not FAILED) − cash. At completion the payment status becomes `BALANCE_DUE`, `PAID` (the booking closes in the same transaction) or `REFUND_PENDING` (an `OVERPAID_ADVANCE` refund for the difference). The booking closes once that refund is processed.
- Auto-complete runs only if `autoCompleteHours` is set (off by default). `auto_complete_at` is fixed when the work is submitted. A 5-minute task and every farmer or provider read of the booking complete it when it is due.
- Cash: the provider records the full balance only (`422` otherwise). Cash is accepted for cash bookings, and for online ones when the snapshotted `allowCashBalance` is on (`409 CASH_NOT_ALLOWED` otherwise). Recording cash abandons an open BALANCE order; a capture that arrives later is refunded through the late-payment path. The farmer confirms (`PAID`, then `CLOSED`) or uses `POST /bookings/:id/dispute-cash`.
- A balance order is valid for 24 hours and must match the current balance (an order with a different amount is abandoned and a new one created).
- `DISPUTED` is parked and read-only (D6): assignments are released with reason `DISPUTED`, the provider is notified and no further actions are offered. The operator still sees the job under past jobs.
- New permission `booking.view` (all officer roles) guards the monitor. List and detail are scoped by `jurisdictionWhere`; a booking outside the officer's area returns 404.
- Earnings are listed by completion date (IST), at most 366 days per request; totals cover the whole range. More than 2,000 jobs in the range sets `truncated`.

## 12. API summary (all under `/api/v1`)

| Area               | Endpoints                                                                                                                                                                                                                                                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings           | `GET/PUT /admin/settings/booking`; `GET /masters/rejection-reasons`                                                                                                                                                                                                                                                                                                 |
| Cancellation       | `GET/POST /admin/cancellation-rules`, `POST /admin/cancellation-rules/:id/deactivate`, `GET /admin/cancellation-rules/preview`                                                                                                                                                                                                                                      |
| Notifications      | `GET /notifications`, `GET /notifications/unread-count`, `POST /notifications/:id/read`, `POST /notifications/read-all`                                                                                                                                                                                                                                             |
| Search and pricing | `GET /search/services`, `GET /search/services/map`, `GET /search/services/:equipmentServiceId`, `POST /pricing/estimate`                                                                                                                                                                                                                                            |
| Farmer bookings    | `POST /bookings`, `GET /bookings`, `GET /bookings/:id`, `POST /bookings/:id/cancel`, `GET /bookings/:id/alternatives`, `POST /bookings/:id/reschedule-requests`, `POST /bookings/:id/reschedule-requests/:rid/respond`, `POST /bookings/:id/confirm-completion`, `POST /bookings/:id/dispute`, `POST /bookings/:id/confirm-cash`, `POST /bookings/:id/dispute-cash` |
| Provider bookings  | `GET /provider/bookings`, `GET /provider/bookings/:id`, `POST /provider/bookings/:id/accept`, `POST /provider/bookings/:id/reject`, `POST /provider/bookings/:id/assign`, `POST /provider/bookings/:id/cancel`, `POST /provider/bookings/:id/cash-received`, `GET /provider/calendar`, `GET /provider/earnings`                                                     |
| Operator           | `GET /operator/jobs`, `GET /operator/jobs/:id`                                                                                                                                                                                                                                                                                                                      |
| Execution (P5)     | `POST /provider/bookings/:id/start`, `POST /provider/bookings/:id/submit-work`, `POST /operator/jobs/:id/start`, `POST /operator/jobs/:id/submit-work`                                                                                                                                                                                                              |
| Payments           | `POST /payments/orders`, `POST /payments/orders/:id/verify`, `GET /payments/orders/:id/status`, `GET /payments/history`                                                                                                                                                                                                                                             |
| Admin              | `GET /admin/bookings`, `GET /admin/bookings/:id`                                                                                                                                                                                                                                                                                                                    |

Every route is documented in Swagger and Postman, following the Milestone 3 drift guards.

## 13. Frontend

| Portal   | Routes                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Farmer   | `/farmer/search` (form, list/map toggle), `/farmer/search/:equipmentServiceId` (detail and calculator), `/farmer/book/:equipmentServiceId` (plot, crop, quantity, date, slot, chemical, instructions, payment mode → review with price breakdown and cancellation terms), `/farmer/bookings`, `/farmer/bookings/:id` (timeline and actions: pay, cancel, reschedule, confirm completion, dispute, confirm cash, pay balance), `/farmer/payments` |
| Provider | `/provider/requests`, `/provider/bookings`, `/provider/bookings/:id` (accept dialog with adjustment, chemical and unit; reject; assign; swap; reschedule; start; submit work; cash received), `/provider/calendar`, `/provider/earnings`                                                                                                                                                                                                         |
| Operator | `/operator/jobs`, `/operator/jobs/:id`                                                                                                                                                                                                                                                                                                                                                                                                           |
| Admin    | `/admin/settings` tabs: Rate caps, Cancellation, Booking settings; `/admin/bookings`, `/admin/bookings/:id`                                                                                                                                                                                                                                                                                                                                      |

Shared components: `NotificationBell`, `MapView`, `BookingStatusBadge`, `BookingTimeline`, `PriceBreakdown`, `SlotPicker`, `PayButton` (Checkout loader), `WeekCalendar`, `TierEditor` (with preview calculator), `ActionBar` driven by `allowedActions`. Menus: wire `findServices`, `myBookings`, `payments`, `requests`, `earnings`, `bookings` (admin). All strings in `en.json` and `te.json` (parity test) and listed in `docs/telugu-review.md`. All new pages pass the 360 / 768 / 1440 px no-sideways-scroll check.

## 14. Security and privacy

- CSRF/origin guard and Zod validation on every write; the existing source-scan test is extended to the new routes.
- Not-yours → 404 on every list and detail route; IDOR tests across farmer ↔ farmer, provider ↔ provider, operator ↔ other providers' jobs, and officers outside jurisdiction.
- Per-user rate limits on search, booking creation, payment order creation and verify.
- Amounts are always computed by the server; client amounts are never trusted.
- Razorpay secret only on the server; the browser gets the key id; notes carry ids only; no secret or card data is logged.
- Plot GPS exposed only after confirmation; provider map points rounded to about 1 km; helpdesk sees masked mobile numbers in the booking monitor.
- Audit actions: `BOOKING_*`, `PAYMENT_*`, `REFUND_*`, `RESCHEDULE_*`, `CANCELLATION_RULE_*`, `BOOKING_SETTINGS_UPDATED`.

## 15. Observability

Structured Pino logs with `requestId`, `bookingId`, `paymentOrderId`; scheduler task start/finish/error with counts and duration; error-level logs for refund failures and payment exceptions; `/health/ready` includes scheduler freshness. (Prometheus metrics remain a later milestone.)

## 16. Testing

- **Unit:** pricing engine (each basis, minimum charge, travel modes, rounding, adjustment bounds, advance round-up, negative balance); state machine (every from/action/actor pair, allowed and refused); cancellation resolver (specificity, boundary hours, validation); IST slot windows.
- **Integration (Vitest + Supertest, real PostGIS test database):** each endpoint's happy path, validation and 404/403 paths; search eligibility (coverage modes, hours, blocks, assignments, own-provider exclusion); notifications written per transition.
- **Concurrency:** N simultaneous accepts on one unit and slot → exactly one; two bookings racing for the last unit; accept vs expiry task; verify vs poller on one payment → one transaction; late capture after timeout → exactly one refund; block creation vs assignment; duplicate idempotency keys.
- **E2E (Playwright, fake gateway):** farmer searches (list and map), books, provider sees the request in the bell, accepts, farmer pays, provider assigns an operator, operator starts and submits work, farmer confirms and pays the balance; a COD variant with cash recording; admin edits a cancellation rule and a farmer cancellation uses it.
- **Manual sandbox checklist:** Razorpay test UPI success and failure, test card, closing Checkout mid-payment, refund.
- **Performance:** §7.

## 17. Phases and exit criteria

| Phase                         | Deliverables                                                                                                                                                                                                                                                                                   | Exit criteria                                                                                                                                                     |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0 Foundations**            | `.env` fixes (§2), docker image, extensions, generated geography columns, spikes (generated column with Prisma, exclusion error shape, Telugu map glyphs), scheduler, idempotency, notifications API and bell, booking settings and cancellation rules (API and admin tabs), rejection reasons | Migrations apply on dev and test; existing 186+ backend and 56+ frontend tests still pass; bell shows seeded notifications; admin can version a cancellation rule |
| **P1 Search, pricing, map**   | Pricing engine, estimate endpoint, search, map endpoint, service detail, farmer search pages, MapView, photo access change                                                                                                                                                                     | Search correctness tests pass; map renders with clustering; estimate equals what booking will charge                                                              |
| **P2 Booking and acceptance** | Booking tables, create, cancel, accept, reject, expire, alternatives, timeline, provider requests, farmer bookings                                                                                                                                                                             | Concurrency tests pass; expiry works with the scheduler stopped (lazy check) and running                                                                          |
| **P3 Payments**               | Gateway port and adapters, orders, verify, poller, timeouts, refunds, late payments, COD path, pay screen                                                                                                                                                                                      | Sandbox checklist passes; no double-apply under races                                                                                                             |
| **P4 Scheduling**             | Assignments with exclusion constraints, assign, swap, calendar, blocks rule, reminders, reschedule, operator jobs                                                                                                                                                                              | Double-booking impossible at the database level; reminders deduplicated across restarts                                                                           |
| **P5 Completion**             | Start, submit work, confirm, dispute, balance online and cash, close, payment history, earnings, admin booking monitor                                                                                                                                                                         | Full E2E flows (online and COD) pass                                                                                                                              |
| **P6 Hardening**              | Performance run, full IDOR and concurrency suites, docs (`api.md`, architecture, README, Swagger, Postman, Telugu review), deployment notes (extensions, CSP, key rotation, webhook before go-live)                                                                                            | `npm run typecheck`, `lint`, `test`, `test:e2e` green; P95 search ≤ 3 s                                                                                           |

**As built (P6), where it adds to or differs from the above:**

- Performance (`npm run perf:search -w backend`, a separate `_perf` database with 20,000 providers, 250,000 farmers and 1,000,000 plots; 10% of providers use area coverage, the rest radius 10–50 km): search service p50 71 ms, p95 141 ms; map p95 113 ms; `GET /search/services` over HTTP p95 226 ms. The coverage step uses `providers_location_gist` (about 6 ms). The largest first page is 24 KiB uncompressed (estimated p95 end to end 0.9 s on Fast 3G, 2.7 s on Slow 3G), so compression at the proxy is recommended. No query changes were needed.
- IDOR suite (`backend/src/idor.test.ts`): 27 farmer, provider, operator and officer endpoints, each called by the owner, by another user of the same role (404 `NOT_FOUND` with the database unchanged) and by a wrong role (403); lists, payment history, calendar and the monitor never include other parties' bookings; every call is checked against the documented paths.
- Concurrency suite (`backend/src/concurrency.test.ts`): block vs accept, one operator on two jobs, reschedule accept vs cancel, duplicate idempotency key, provider and operator starting together, confirm vs auto-complete, cash vs online balance, two cash records. It exposed a deadlock: verify and the poller locked the payment order before the booking, while cash recording and cancellation lock the booking first. `applyCapturedPayment` and `settleRefund` now lock the booking first (the rule is stated in the architecture and deployment notes).
- §14: helpdesk users see farmer, provider and operator mobile numbers masked (`98XXXXXX10`) in the booking monitor detail; officers see them in full.
- E2E (`frontend/e2e/booking.spec.ts`, fake gateway, scheduler off): the online journey (search list and map, book, bell, accept, pay advance, assign operator, operator start and submit, confirm, pay balance, payment history and earnings), the cash journey (record cash, farmer confirms) and an administrator's cancellation rule deciding a farmer's refund (40% of the advance).
- Docs: `docs/api.md` (M4 conventions, error codes, booking lifecycle, regenerated endpoint tables), `docs/architecture.md` (Milestone 4 notes), `docs/deployment.md` (new: extensions, secrets and Razorpay key rotation, webhook before go-live, CSP, proxy and compression, scheduler, lock order, performance), README, Postman (eight Milestone 4 folders, 50 requests with `Idempotency-Key: {{$guid}}`).
- The search-ordering test now uses a plot of its own far from other fixtures; with many providers in the shared test database the fixed 20-row page could push its providers off page 1.

## 18. Risks

| Risk                                                                          | Mitigation                                                                            |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Prisma cannot model generated geography columns                               | P0 spike; trigger-maintained column as fallback                                       |
| OpenFreeMap availability or missing Telugu glyphs                             | Style URL is configuration; self-host tiles for production; English labels fallback   |
| Payment captured after the booking was cancelled                              | Automatic `LATE_PAYMENT` refund, tested                                               |
| Poller lag without a webhook                                                  | Verify on Checkout success covers the normal case; webhook recommended before go-live |
| Exclusion constraint error shape via the pg adapter                           | P0 spike and a tested helper                                                          |
| Policy values (fees, tax, advance %, tiers) not yet decided by the department | All are admin settings with neutral defaults and snapshots per booking                |

## 19. Deferred

SMS and push channels, webhook, settlements and ledger, invoices and GST, grievances and dispute resolution, reviews and ratings, OTP/GPS/offline execution (SRS §3.8), weather, call masking, assisted booking by field agents, plot pin picker on the map.
