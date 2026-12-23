# Deployment notes

These notes cover what must be in place before Mana Yantram (through Milestone 4) runs anywhere other than a developer machine. They complement the environment examples (`backend/.env.example`, `frontend/.env.example`) and the [architecture](architecture.md).

## Database

- **PostgreSQL 16 or newer with PostGIS 3.4 or newer.** The `202612030001_m4_foundations` migration runs `CREATE EXTENSION IF NOT EXISTS postgis` and `btree_gist`. On a managed database where the application user cannot create extensions, have an administrator create both in the application database before running `npm run db:migrate -w backend` (`prisma migrate deploy`). Docker Compose uses `postgis/postgis:18-3.6`, which ships both.
- The application user needs no superuser rights once the extensions exist. Only the test and performance tooling create or drop databases.
- **Indexes the search relies on:** `providers_location_gist` and the plots' geography index. After a large import, run `ANALYZE`. The benchmark (below) prints the `EXPLAIN ANALYZE` of the coverage step and fails if the GIST index is not used.
- **Backups:** include the database and the `STORAGE_ROOT` folder (uploaded documents and photos) in the same backup schedule. Money rows (`payment_orders`, `payment_transactions`, `refunds`) are never deleted by the application.

## Secrets and keys

- Keep `JWT_ACCESS_SECRET`, `FIELD_ENCRYPTION_KEY`, `AADHAAR_HASH_KEY` and `RAZORPAY_KEY_SECRET` in the host's secret store, not in files in the repository. Production startup refuses `PAYMENT_GATEWAY=fake` and demo seeding.
- **Rotate the Razorpay test secret before any shared deployment.** A test key secret was pasted into a development chat during Milestone 4, so treat it as exposed: in the Razorpay Dashboard (Account & Settings → API Keys) regenerate the test key, update `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` on the server, and restart the API. Live keys are generated separately at go-live, after KYC, and must never be used on a test or staging server.
- `SENSITIVE_HMAC_KEYS` (comma-separated `id:secret` pairs, newest first, each secret 32+ characters) is required in production. It signs the farmer's job codes and the idempotency fingerprints of the start and submit-work requests that carry them; each purpose gets its own key derived with HKDF, and each stored value records the id of the key that signed it. **To rotate:** generate a new secret, put `newid:newsecret` first and keep the old pair after it, deploy, and remove the old pair after 48 hours (the longest an idempotency key lives; job codes last 15 minutes). A pair removed too early only makes codes and replays signed with it fail verification: the farmer asks for a new code and the client retries with a fresh `Idempotency-Key`.
- Rotation procedure for any Razorpay key: generate the new key, deploy it, restart all API instances, then confirm `POST /payments/orders` works. Orders created before the rotation stay valid for verification and polling, because they belong to the same Razorpay account and those calls use whichever key is configured. `FIELD_ENCRYPTION_KEY` cannot be rotated in place yet (bank account numbers would need re-encryption), so generate it once and keep it safe.
- The browser only ever receives the Razorpay key id, returned with each order. Logs carry order and booking ids, never secrets or card data.

## Payments before go-live

- **Add the Razorpay webhook.** Today a payment is confirmed when the browser returns from Checkout (`verify`) or, failing that, by the poller (every minute at first, then every 10 minutes until the payment deadline). That is correct but slow when a farmer closes the browser mid-payment. Before go-live, add a webhook endpoint for `payment.captured`, `payment.failed`, `refund.processed` and `refund.failed` that verifies the `X-Razorpay-Signature` with a separate webhook secret and applies events through the same idempotent functions the poller uses (`applyCapturedPayment`, `settleRefund`). Keep the poller as a fallback.
- Run the manual sandbox checklist with real test keys: UPI success and failure, a test card, closing Checkout mid-payment, and a refund.
- Policy values (platform fee, tax, advance percentage, cancellation tiers, cash on completion for online bookings) are admin settings with neutral defaults; confirm them with the department before go-live. Each booking snapshots the values in force when it was requested.

## Content Security Policy

The API already sends Helmet's default headers (its responses are JSON). The frontend is static files; serve them with a policy along these lines and adjust the API origin:

```
default-src 'self';
script-src 'self' https://checkout.razorpay.com;
frame-src https://api.razorpay.com https://checkout.razorpay.com;
connect-src 'self' https://api.example.gov.in https://tiles.openfreemap.org https://lumberjack.razorpay.com;
img-src 'self' data: blob: https://tiles.openfreemap.org;
style-src 'self' 'unsafe-inline';
font-src 'self';
worker-src 'self' blob:;
child-src blob:;
base-uri 'self';
form-action 'self';
frame-ancestors 'none';
```

- `script-src` and `frame-src` allow Razorpay Checkout (`checkout.razorpay.com/v1/checkout.js` opens a frame on `api.razorpay.com`).
- `connect-src` and `img-src` allow the OpenFreeMap style, vector tiles, glyphs and sprites; MapLibre GL needs `worker-src blob:`. If tiles are self-hosted (recommended for production, set `VITE_MAP_STYLE_URL`), replace `tiles.openfreemap.org` with that host.
- `style-src 'unsafe-inline'` is needed by MapLibre and Radix positioning. Test the policy in report-only mode first (`Content-Security-Policy-Report-Only`) and check the search map, the payment screen and file uploads.

## Reverse proxy

- Terminate TLS at the proxy and set `COOKIE_SECURE=true` and the exact `CORS_ORIGIN`.
- **Set Express `trust proxy` before deploying behind a proxy.** The app does not set it today, so behind a proxy every request appears to come from the proxy's address and the per-IP login and registration limits would apply to all users together. Set it to the number of proxy hops (usually `1`) and make the proxy send `X-Forwarded-For`.
- **Enable gzip or Brotli for JSON.** The API does not compress responses itself. The largest search page is about 24 KiB uncompressed, which is around 2.5 s on Slow 3G; compressed it is a fraction of that.
- Allow request bodies up to the upload limit for `/api/v1/files`.

## Background tasks

- The scheduler runs inside the API process (`SCHEDULER_ENABLED=true`). It uses a lease table, so several API instances can run it safely: each task runs on one instance at a time. Do not disable it in production: booking expiry, payment timeouts, payment and refund polling, reminders, reschedule expiry, auto-complete and purges depend on it.
- `/api/v1/health/ready` reports each task's last finish and flags one that has not finished for five times its interval. Point the load balancer's readiness check and the monitoring at it.

## Concurrency rule for future changes

Any transaction that touches a booking and its money must lock the booking row first and only then the payment order or refund (`lockBooking`, then `SELECT … FOR UPDATE` on the order). The opposite order deadlocked against cash recording and was fixed in Milestone 4; `backend/src/concurrency.test.ts` covers it.

## Performance check

`npm run perf:search -w backend` builds a separate `_perf` database (20,000 providers, 250,000 farmers, 1,000,000 plots), then measures the search service, the map endpoint and the HTTP search and prints the coverage plan. Add `-- --reseed` to rebuild the data. The Milestone 4 run (local Windows machine, PostgreSQL 18, PostGIS 3.6) measured:

| Measure                              | p50   | p95    | max    |
| ------------------------------------ | ----- | ------ | ------ |
| Search service, 300 random plots     | 71 ms | 141 ms | 732 ms |
| Map search, 100 boxes (~90 × 65 km)  | 64 ms | 113 ms | 155 ms |
| `GET /search/services` over HTTP, 40 | 81 ms | 226 ms | 248 ms |

The coverage step used `providers_location_gist` (about 6 ms). With transfer time for the largest first page, the estimated p95 end to end is about 0.9 s on Fast 3G and 2.7 s on Slow 3G uncompressed, within the 3 s target. Enable compression to keep that margin.
