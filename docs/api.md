# REST API

Use base URL `http://localhost:5000/api/v1` in local development. Swagger UI is at `/api-docs/` and the OpenAPI document is at `/api-docs/openapi.json` (development only). A Postman collection and local environment are in `docs/postman/`. The tables below are generated from the OpenAPI document with `npx tsx scripts/api-table.ts` (run in `backend/`), and tests keep the OpenAPI document, the Postman collection and the real routes in step.

## Conventions

- **Authentication.** Send `Authorization: Bearer <access token>`. Access tokens last 15 minutes; a rotating refresh cookie (`mana_refresh`, HttpOnly, scoped to `/api/v1/auth`) renews them. Every account signs in with a username and password; there is no OTP.
- **CSRF.** Send `X-CSRF-Protection: 1` on every write request.
- **Temporary passwords.** Accounts created by someone else (department users, operators, assisted farmers) must change their password first: every other endpoint answers `403 PASSWORD_CHANGE_REQUIRED` until they do. Only `GET /auth/me`, `PATCH /auth/change-password` and the logout endpoints work meanwhile.
- **Envelope.** Success: `{ success, message, data }`. Failure: `{ success: false, message, code, errors[], requestId }`, where `errors` lists `{ field, message }` pairs for 409 and 422 responses.
- **Pagination.** Lists take `?page=1&pageSize=20` (maximum 100) and return `{ items, page, pageSize, total }`.
- **Ownership and jurisdiction.** A resource that is not yours, and not inside an officer's jurisdiction, answers `404 NOT_FOUND` (never 403), so identifiers cannot be probed. Writes that carry a location answer `403 OUT_OF_JURISDICTION` when it is outside the caller's area.
- **Money** is integer paise (rupees x 100). **Area** is acres with two decimals, returned as strings. **Location** is latitude 6 to 38 and longitude 68 to 98. **Working hours** are `HH:MM` (an end of `24:00` is allowed).
- **Uploads** are two steps: `POST /files` (multipart) returns an id, and a later JSON body submits that id, which attaches the file. Unattached uploads are removed after 24 hours.
- **Idempotency.** Every booking, payment, scheduling and completion write takes an `Idempotency-Key` header (a UUID). A repeat with the same key and body replays the first response; the same key with a different body answers `422 IDEMPOTENCY_KEY_REUSED`; a repeat while the first is still running answers `409 IDEMPOTENCY_IN_PROGRESS`. Keys are scoped to the user and kept for 48 hours.
- **Time.** Dates are `YYYY-MM-DD` in India Standard Time (UTC+05:30, no daylight saving). Slots are `MORNING` (until 13:00), `AFTERNOON` (from 13:00) and `FULL_DAY`, cut by the provider's working hours. Instants are ISO 8601 in UTC.
- **Contact details.** A provider sees the farmer's mobile, and the farmer the provider's and operator's, only from `CONFIRMED` onwards. Helpdesk users see every mobile number masked (`98XXXXXX10`) in the booking monitor.
- **Payments** are Razorpay Checkout. `POST /payments/orders` creates an order and returns only the public key id; the browser opens Checkout and sends the result to `/payments/orders/{id}/verify`, which checks the signature on the server and then fetches the payment from Razorpay before crediting it. A background poller settles orders whose browser never came back. The Razorpay secret never leaves the server.
- **Sensitive data.** Aadhaar numbers are never stored in full or returned (only the last four digits and a keyed hash). Bank account numbers are encrypted and returned masked; only `GET /admin/providers/{id}/bank-account/reveal` returns the number, and it is audited.

## Error codes

| Code                                                                                                                                         | Status | Meaning                                                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `VALIDATION_ERROR`                                                                                                                           | 422    | Invalid input; `errors[]` lists the fields                                                                                                                   |
| `INVALID_CREDENTIALS`                                                                                                                        | 401    | Wrong username or password (one generic message)                                                                                                             |
| `ACCOUNT_DEACTIVATED`                                                                                                                        | 403    | Correct password, but the account is deactivated                                                                                                             |
| `PASSWORD_CHANGE_REQUIRED`                                                                                                                   | 403    | A temporary password is still in force                                                                                                                       |
| `ACCESS_DENIED`                                                                                                                              | 403    | Role or permission missing                                                                                                                                   |
| `OUT_OF_JURISDICTION`                                                                                                                        | 403    | The location is outside the caller's jurisdiction                                                                                                            |
| `ROLE_NOT_GRANTABLE`                                                                                                                         | 403    | The role is above the caller's level, or the account type cannot add it                                                                                      |
| `NOT_FOUND`                                                                                                                                  | 404    | Missing, not yours, or outside your jurisdiction                                                                                                             |
| `USERNAME_TAKEN`, `MOBILE_TAKEN`, `AADHAAR_TAKEN`                                                                                            | 409    | Uniqueness conflicts, reported on the offending field                                                                                                        |
| `ROLE_EXISTS`, `PROFILE_EXISTS`, `SERVICE_EXISTS`, `CAP_EXISTS`                                                                              | 409    | Already present                                                                                                                                              |
| `PROFILE_REQUIRED`                                                                                                                           | 409    | The farmer or provider profile has not been created yet                                                                                                      |
| `INVALID_STATE`                                                                                                                              | 409    | The action is not allowed in the provider's current status                                                                                                   |
| `BLOCK_OVERLAP`                                                                                                                              | 409    | The blocked period overlaps another for that unit                                                                                                            |
| `APPLICATION_INCOMPLETE`                                                                                                                     | 422    | Submit or approve before everything is in place; `errors[]` names what is missing                                                                            |
| `FILE_NOT_AVAILABLE`                                                                                                                         | 422    | The file is not yours, is already attached, or is in the wrong bucket                                                                                        |
| `RATE_ABOVE_CAP`                                                                                                                             | 422    | The rate exceeds the applicable cap (only while rate caps are enabled)                                                                                       |
| `PLOT_LIMIT`, `UNIT_LIMIT`                                                                                                                   | 422    | Per-farmer plot limit, per-equipment unit limit                                                                                                              |
| `FILE_TOO_LARGE`                                                                                                                             | 413    | Over the size limit for the upload purpose                                                                                                                   |
| `FILE_TYPE_NOT_ALLOWED`                                                                                                                      | 415    | The file's real type (from its bytes) is not allowed                                                                                                         |
| `RATE_LIMITED`                                                                                                                               | 429    | Too many attempts; see `Retry-After`                                                                                                                         |
| `SLOT_UNAVAILABLE`                                                                                                                           | 409    | The machine cannot do the work on that date and slot; `errors[]` says why (`NOT_WORKING_DAY`, `SLOT_TOO_SHORT`, `NEEDS_FULL_DAY`, `TOO_LONG`, `UNAVAILABLE`) |
| `DUPLICATE_REQUEST`                                                                                                                          | 409    | The plot already has an open request for that work and date                                                                                                  |
| `TOO_LATE_TO_REQUEST`                                                                                                                        | 409    | The provider would have no time left to answer before the slot                                                                                               |
| `PROVIDER_NOT_ACTIVE`, `EQUIPMENT_INACTIVE`                                                                                                  | 409    | The provider is no longer approved, or the machine is no longer active                                                                                       |
| `REQUEST_EXPIRED`                                                                                                                            | 409    | The provider's answer came after the accept deadline                                                                                                         |
| `UNIT_NOT_AVAILABLE`, `NO_RESERVATION`                                                                                                       | 409    | No free unit for the window, or the booking has lost its reserved unit                                                                                       |
| `OPERATOR_BUSY`                                                                                                                              | 409    | The operator already has a job at that time                                                                                                                  |
| `BLOCK_CONFLICTS_BOOKING`                                                                                                                    | 409    | The blocked period overlaps a reserved job                                                                                                                   |
| `EQUIPMENT_HAS_BOOKINGS`, `UNIT_HAS_BOOKINGS`, `OPERATOR_HAS_JOBS`                                                                           | 409    | Cannot deactivate while future jobs depend on it                                                                                                             |
| `RESCHEDULE_PENDING`, `RESCHEDULE_LIMIT`, `RESCHEDULE_OWN_REQUEST`, `RESCHEDULE_NOT_PENDING`, `RESCHEDULE_EXPIRED`, `TOO_LATE_TO_RESCHEDULE` | 409    | Reschedule rules: one open request, a maximum number, the other party answers, before the slot                                                               |
| `TOO_EARLY_TO_START`                                                                                                                         | 409    | The job can be started only on the booked day (IST)                                                                                                          |
| `OTP_INVALID`                                                                                                                                | 422    | The job code is wrong; the attempt is counted (5 allowed per code)                                                                                           |
| `OTP_NOT_ACTIVE`                                                                                                                             | 422    | No usable code: none issued, already used, expired or locked after 5 wrong tries. The farmer asks for a new one                                              |
| `CASH_NOT_ALLOWED`                                                                                                                           | 409    | The balance of this online booking must be paid online (booking setting `allowCashBalance` is off)                                                           |
| `PAYMENT_WINDOW_CLOSED`                                                                                                                      | 409    | The time to pay the advance has run out                                                                                                                      |
| `PAYMENT_SIGNATURE_INVALID`                                                                                                                  | 422    | The Checkout signature did not verify                                                                                                                        |
| `PAYMENT_GATEWAY_UNAVAILABLE`                                                                                                                | 502    | Razorpay could not be reached; try again                                                                                                                     |
| `IDEMPOTENCY_KEY_REQUIRED`, `IDEMPOTENCY_KEY_REUSED`                                                                                         | 422    | Missing `Idempotency-Key`, or the key was used with a different body                                                                                         |
| `IDEMPOTENCY_IN_PROGRESS`, `CONFLICT_RETRY`                                                                                                  | 409    | The same request is still running, or a concurrent change won; retry                                                                                         |
| `RULE_CONFLICT`, `LAST_STATEWIDE_RULE`                                                                                                       | 409    | Cancellation rules: an overlapping version, or the last statewide rule                                                                                       |
| `LGD_CODE_TAKEN`, `CODE_TAKEN`                                                                                                               | 409    | Master data: that LGD code or code is already used                                                                                                           |
| `PARENT_INACTIVE`                                                                                                                            | 409    | A mandal or village cannot be reactivated while its district or mandal is inactive                                                                           |
| `PROTECTED_MASTER`                                                                                                                           | 409    | The app needs this master entry (ID proof, bank proof, registration certificate, "Other"), so it cannot be deactivated                                       |
| `OPERATION_IN_USE`                                                                                                                           | 409    | An equipment listing uses this operation under the category, so it cannot be removed from it                                                                 |
| `STORAGE_UNAVAILABLE`                                                                                                                        | 503    | Readiness only: the file storage folder is missing or not writable                                                                                           |

## Provider application status

`DRAFT` (provider edits, then **submit**) becomes `SUBMITTED` (locked while the department reviews). An officer then **approves** (`APPROVED`), **returns** with remarks (`RETURNED`, the provider fixes the flagged items and resubmits) or **rejects** (`REJECTED`, final). An approved provider can be **suspended** (`SUSPENDED`, then **reinstated**) or **blacklisted** (final, from approved or suspended). Edits are allowed as follows:

| Section                                                  | DRAFT / RETURNED | APPROVED / SUSPENDED         | SUBMITTED | REJECTED / BLACKLISTED |
| -------------------------------------------------------- | ---------------- | ---------------------------- | --------- | ---------------------- |
| Profile, provider documents, bank account                | yes              | change request when approved | locked    | locked                 |
| Equipment, units, photos, rate card, equipment documents | yes              | yes                          | locked    | locked                 |
| Coverage and working hours                               | yes              | yes                          | locked    | locked                 |
| Operators and availability blocks                        | yes              | yes                          | yes       | locked                 |

Approval needs every required document and the bank account accepted. Returning needs a remark, a field remark, or a returned item. Rejecting needs remarks. Only `provider.view` holders in the provider's jurisdiction can see an application; `provider.verify` allows review, approve, return, reject and the bank reveal; `provider.suspend` allows suspend, blacklist and reinstate.

For approved providers, profile, provider document, and bank writes stage one shared draft. `GET /providers/me` returns the approved values and the proposal in `changeRequest`. Submit the draft with `POST /providers/me/change-request/submit`. Discard a draft or returned proposal with `DELETE /providers/me/change-request`.

Officers can find submitted changes with `GET /admin/providers?status=PROFILE_CHANGES`. Use `POST /admin/providers/{id}/change-requests/{requestId}/verify` with the submitted `revision` and an `APPROVE` or `RETURN` action. Return requires `remarks` and allows corrections and resubmission. Approval publishes the proposal atomically. Any location change must be within the approving officer's jurisdiction. The proposed bank number can be revealed with `GET /admin/providers/{id}/change-requests/{requestId}/bank-account/reveal?revision=...`, which requires `provider.verify` and records an audit entry.

## Booking lifecycle

A farmer's request starts `REQUESTED`. The provider **accepts** it before the accept deadline (an online booking then waits in `AWAITING_ADVANCE` until the advance is paid; a cash booking goes straight to `CONFIRMED`), **rejects** it with a reason, or lets it `EXPIRE`. The provider then **assigns** an operator (or themself) and a unit (`SCHEDULED`; reassigning is allowed). On the day the operator or provider **starts** the job (`IN_PROGRESS`) and **submits** the area actually worked (`WORK_SUBMITTED`), which fixes the final bill. The farmer **confirms** (or it completes automatically after the review window), giving `COMPLETED` with the balance due; once the balance is paid online, or cash is recorded by the provider and confirmed by the farmer, the booking is `CLOSED`. A farmer can **dispute** submitted work or a cash record (`DISPUTED`, read-only until support resolves it). Either side can **cancel** until the job starts; the refund of an advance follows the cancellation tiers snapshotted on the booking when it was requested, and a provider cancellation always refunds in full. Confirmed and scheduled bookings can be **moved** by a reschedule request that the other side accepts or declines.

| Payment status                   | Meaning                                                 |
| -------------------------------- | ------------------------------------------------------- |
| `NOT_DUE`                        | Nothing to pay yet (requested, or cash booking)         |
| `ADVANCE_DUE`                    | Accepted online booking waiting for the advance         |
| `ADVANCE_PAID`                   | Advance captured                                        |
| `BALANCE_DUE`                    | Work confirmed; the rest of the final bill is due       |
| `CASH_RECORDED`                  | The provider recorded cash; waiting for the farmer      |
| `PAID`                           | Fully settled                                           |
| `REFUND_PENDING`                 | A refund has been started with Razorpay                 |
| `REFUNDED`, `PARTIALLY_REFUNDED` | After a cancellation or an advance above the final bill |

## Endpoints

### Health

| Method and path   | Access | Purpose                                     |
| ----------------- | ------ | ------------------------------------------- |
| GET /health       | Public | Check liveness                              |
| GET /health/ready | Public | Check PostgreSQL and file storage readiness |

### Authentication

| Method and path             | Access                              | Purpose                                    |
| --------------------------- | ----------------------------------- | ------------------------------------------ |
| POST /auth/register         | CSRF header (cookie or credentials) | Register a farmer or provider              |
| POST /auth/login            | CSRF header (cookie or credentials) | Sign in                                    |
| POST /auth/refresh          | CSRF header (cookie or credentials) | Rotate a refresh token                     |
| POST /auth/logout           | CSRF header (cookie or credentials) | Revoke the session from the refresh cookie |
| POST /auth/logout-all       | Bearer and CSRF header              | Revoke all account sessions                |
| GET /auth/me                | Bearer                              | Get the current authenticated user         |
| PATCH /auth/change-password | Bearer and CSRF header              | Change password and revoke all sessions    |

### Account

| Method and path      | Access                 | Purpose                |
| -------------------- | ---------------------- | ---------------------- |
| GET /users/profile   | Bearer                 | Get profile details    |
| PATCH /users/profile | Bearer and CSRF header | Update profile details |

### Portals

| Method and path       | Access | Purpose                        |
| --------------------- | ------ | ------------------------------ |
| GET /portals/farmer   | Bearer | Check farmer portal access     |
| GET /portals/provider | Bearer | Check provider portal access   |
| GET /portals/operator | Bearer | Check operator portal access   |
| GET /portals/admin    | Bearer | Check department portal access |

### Accounts

| Method and path                       | Access                            | Purpose                                                             |
| ------------------------------------- | --------------------------------- | ------------------------------------------------------------------- |
| POST /auth/roles                      | Bearer and CSRF header            | Add the other public role (farmer or provider) to your account      |
| GET /admin/users                      | Bearer, permission `users.manage` | List users in your jurisdiction                                     |
| POST /admin/users                     | Bearer, permission `users.manage` | Create a department user with a temporary password                  |
| GET /admin/users/{id}                 | Bearer, permission `users.manage` | Get one user                                                        |
| POST /admin/users/{id}/deactivate     | Bearer, permission `users.manage` | Deactivate a user and revoke all of their sessions                  |
| POST /admin/users/{id}/reactivate     | Bearer, permission `users.manage` | Reactivate a user                                                   |
| POST /admin/users/{id}/reset-password | Bearer, permission `users.manage` | Set a new temporary password (forces a change and revokes sessions) |

### Rate caps

| Method and path                       | Access                               | Purpose                                                              |
| ------------------------------------- | ------------------------------------ | -------------------------------------------------------------------- |
| GET /admin/settings/rate-caps-enabled | Bearer, permission `settings.manage` | Is rate cap enforcement on?                                          |
| PUT /admin/settings/rate-caps-enabled | Bearer, permission `settings.manage` | Switch rate cap enforcement on or off (audited)                      |
| GET /admin/rate-caps                  | Bearer, permission `settings.manage` | List rate caps                                                       |
| POST /admin/rate-caps                 | Bearer, permission `settings.manage` | Create a district or statewide cap                                   |
| PATCH /admin/rate-caps/{id}           | Bearer, permission `settings.manage` | Change a cap's maximum or activate or deactivate it                  |
| GET /masters/rate-cap                 | Bearer                               | The cap that applies to your district, for the rate form (providers) |

### Masters

| Method and path                     | Access | Purpose                                                              |
| ----------------------------------- | ------ | -------------------------------------------------------------------- |
| GET /masters/districts              | Public | List active districts                                                |
| GET /masters/districts/{id}/mandals | Public | List a district's active mandals                                     |
| GET /masters/mandals/{id}/villages  | Public | List a mandal's active villages                                      |
| GET /masters/categories             | Public | Service categories with their operations and required document types |
| GET /masters/document-types         | Public | Active document types                                                |
| GET /masters/crops                  | Public | Active crops                                                         |
| GET /masters/ifsc/{ifsc}            | Bearer | Look up an IFSC in the optional directory                            |
| GET /masters/rejection-reasons      | Public | Reasons a provider can give when declining a request                 |

### Files

| Method and path    | Access                 | Purpose                                                              |
| ------------------ | ---------------------- | -------------------------------------------------------------------- |
| GET /files/{id}    | Bearer                 | Download a file you own, or a provider file inside your jurisdiction |
| DELETE /files/{id} | Bearer and CSRF header | Delete one of your own unattached uploads                            |
| POST /files        | Bearer and CSRF header | Upload a file (step 1 of 2)                                          |

### Farmers

| Method and path                   | Access                           | Purpose                                                                                               |
| --------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| POST /farmers/me                  | Bearer and CSRF header           | Create the farmer profile                                                                             |
| GET /farmers/me                   | Bearer                           | Get the farmer profile (Aadhaar masked)                                                               |
| PATCH /farmers/me                 | Bearer and CSRF header           | Update the farmer profile                                                                             |
| GET /farmers/me/plots             | Bearer                           | List active plots                                                                                     |
| POST /farmers/me/plots            | Bearer and CSRF header           | Add a plot (at most 50 active)                                                                        |
| GET /farmers/me/plots/{plotId}    | Bearer                           | Get a plot                                                                                            |
| PATCH /farmers/me/plots/{plotId}  | Bearer and CSRF header           | Update a plot; crops replaces the full set                                                            |
| DELETE /farmers/me/plots/{plotId} | Bearer and CSRF header           | Soft-delete a plot                                                                                    |
| GET /admin/farmers                | Bearer, permission `farmer.view` | Farmers in your jurisdiction (field agents see their own registrations; helpdesk sees masked mobiles) |
| GET /admin/farmers/{id}           | Bearer, permission `farmer.view` | One farmer with plots                                                                                 |

### Assisted registration

| Method and path                   | Access                                        | Purpose                                |
| --------------------------------- | --------------------------------------------- | -------------------------------------- |
| POST /assisted/farmers            | Bearer, permission `farmer.register_assisted` | Register a farmer on their behalf      |
| GET /assisted/farmers             | Bearer, permission `farmer.register_assisted` | Farmers you registered                 |
| GET /assisted/farmers/{id}        | Bearer, permission `farmer.register_assisted` | One farmer you registered, with plots  |
| POST /assisted/farmers/{id}/plots | Bearer, permission `farmer.register_assisted` | Add a plot for a farmer you registered |

### Providers

| Method and path                        | Access                 | Purpose                                                                                          |
| -------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| POST /providers/me                     | Bearer and CSRF header | Create the provider application (status DRAFT)                                                   |
| GET /providers/me                      | Bearer                 | Get the application: status, latest return remarks, masked bank account, coverage, hours, counts |
| PATCH /providers/me                    | Bearer and CSRF header | Update the profile (DRAFT or RETURNED)                                                           |
| GET /providers/me/documents            | Bearer                 | Required documents merged with uploaded ones                                                     |
| PUT /providers/me/documents            | Bearer and CSRF header | Attach an uploaded file as a document (replaces the previous one and resets review)              |
| DELETE /providers/me/documents/{id}    | Bearer and CSRF header | Remove a document                                                                                |
| PUT /providers/me/bank-account         | Bearer and CSRF header | Save the bank account (encrypted at rest, always returned masked)                                |
| PUT /providers/me/coverage             | Bearer and CSRF header | Set the service coverage (radius or areas)                                                       |
| PUT /providers/me/working-hours        | Bearer and CSRF header | Replace the weekly working hours                                                                 |
| GET /providers/me/checklist            | Bearer                 | Submission checklist and whether the application can be submitted                                |
| POST /providers/me/submit              | Bearer and CSRF header | Submit (or resubmit) for verification                                                            |
| GET /providers/me/verification-history | Bearer                 | Every status change, newest first; actors are shown as roles                                     |

### Equipment

| Method and path                                          | Access                 | Purpose                                                         |
| -------------------------------------------------------- | ---------------------- | --------------------------------------------------------------- |
| GET /providers/me/equipment                              | Bearer                 | List equipment with unit and service counts and the first photo |
| POST /providers/me/equipment                             | Bearer and CSRF header | Create equipment with its units and 1 to 5 photos               |
| GET /providers/me/equipment/{id}                         | Bearer                 | Equipment detail: photos, units and rate card                   |
| PATCH /providers/me/equipment/{id}                       | Bearer and CSRF header | Update equipment details                                        |
| POST /providers/me/equipment/{id}/activate               | Bearer and CSRF header | Activate equipment                                              |
| POST /providers/me/equipment/{id}/deactivate             | Bearer and CSRF header | Deactivate equipment (there is no hard delete)                  |
| PUT /providers/me/equipment/{id}/photos                  | Bearer and CSRF header | Set the ordered photo list                                      |
| GET /providers/me/equipment/{id}/units                   | Bearer                 | List units                                                      |
| POST /providers/me/equipment/{id}/units                  | Bearer and CSRF header | Add units with the next labels (50 per equipment)               |
| PATCH /providers/me/equipment/{id}/units/{unitId}        | Bearer and CSRF header | Set a unit's registration number, drone UIN or status           |
| GET /providers/me/equipment/{id}/services                | Bearer                 | The rate card                                                   |
| POST /providers/me/equipment/{id}/services               | Bearer and CSRF header | Add a rate-card line (revives a removed one)                    |
| PATCH /providers/me/equipment/{id}/services/{serviceId}  | Bearer and CSRF header | Update a rate-card line; unspecified fields keep their values   |
| DELETE /providers/me/equipment/{id}/services/{serviceId} | Bearer and CSRF header | Remove a rate-card line (soft delete)                           |

### Availability

| Method and path                                      | Access                 | Purpose                                         |
| ---------------------------------------------------- | ---------------------- | ----------------------------------------------- |
| GET /providers/me/availability                       | Bearer                 | Blocked periods for all units (at most 92 days) |
| GET /providers/me/units/{unitId}/blocks              | Bearer                 | Blocked periods for one unit                    |
| POST /providers/me/units/{unitId}/blocks             | Bearer and CSRF header | Block a period (at most 180 days)               |
| DELETE /providers/me/units/{unitId}/blocks/{blockId} | Bearer and CSRF header | Remove a blocked period                         |

### Operators

| Method and path                                  | Access                 | Purpose                                                     |
| ------------------------------------------------ | ---------------------- | ----------------------------------------------------------- |
| GET /providers/me/operators                      | Bearer                 | List your operators                                         |
| POST /providers/me/operators                     | Bearer and CSRF header | Create an operator with a temporary password                |
| GET /providers/me/operators/{id}                 | Bearer                 | One operator                                                |
| PATCH /providers/me/operators/{id}               | Bearer and CSRF header | Update name, mobile or licence                              |
| PUT /providers/me/operators/{id}/equipment       | Bearer and CSRF header | Replace the assigned equipment                              |
| POST /providers/me/operators/{id}/deactivate     | Bearer and CSRF header | Deactivate the operator and revoke their sessions           |
| POST /providers/me/operators/{id}/activate       | Bearer and CSRF header | Reactivate the operator                                     |
| POST /providers/me/operators/{id}/reset-password | Bearer and CSRF header | Set a new temporary password                                |
| GET /operator/me                                 | Bearer                 | The operator's own profile, employer and assigned equipment |

### Verification

| Method and path                                     | Access                                | Purpose                                                           |
| --------------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| GET /admin/providers                                | Bearer, permission `provider.view`    | Review queue (SUBMITTED is oldest first) with pending-item counts |
| GET /admin/providers/{id}                           | Bearer, permission `provider.view`    | Full application detail with documents, equipment and history     |
| POST /admin/providers/{id}/documents/{docId}/review | Bearer, permission `provider.verify`  | Accept or return one document                                     |
| POST /admin/providers/{id}/bank-account/review      | Bearer, permission `provider.verify`  | Accept or return the bank account (SUBMITTED only)                |
| GET /admin/providers/{id}/bank-account/reveal       | Bearer, permission `provider.verify`  | Reveal the full account number (audited)                          |
| POST /admin/providers/{id}/verify                   | Bearer, permission `provider.verify`  | Approve, return or reject a SUBMITTED application                 |
| POST /admin/providers/{id}/suspend                  | Bearer, permission `provider.suspend` | Suspend an approved provider                                      |
| POST /admin/providers/{id}/blacklist                | Bearer, permission `provider.suspend` | Blacklist an approved or suspended provider (final)               |
| POST /admin/providers/{id}/reinstate                | Bearer, permission `provider.suspend` | Reinstate a suspended provider                                    |

### Search

| Method and path           | Access                 | Purpose                                                                     |
| ------------------------- | ---------------------- | --------------------------------------------------------------------------- |
| GET /search/services      | Bearer                 | Services that can do the job on your plot, date and slot, ranked            |
| GET /search/services/map  | Bearer                 | The same results as GeoJSON, one point per provider at about 1 km precision |
| GET /search/services/{id} | Bearer                 | A listed service: provider, equipment, photos, rate card and coverage       |
| POST /pricing/estimate    | Bearer and CSRF header | Price breakdown for one service on your plot (the booking charges the same) |

### Bookings

| Method and path                     | Access                 | Purpose                                                            |
| ----------------------------------- | ---------------------- | ------------------------------------------------------------------ |
| POST /bookings                      | Bearer and CSRF header | Request a booking (priced on the server, same as the estimate)     |
| GET /bookings                       | Bearer                 | Your bookings                                                      |
| GET /bookings/{id}                  | Bearer                 | One of your bookings, with its timeline                            |
| GET /bookings/{id}/alternatives     | Bearer                 | Other services for the same job after a rejection or expiry        |
| POST /bookings/{id}/cancel          | Bearer and CSRF header | Cancel your booking (refund by the snapshotted cancellation terms) |
| GET /provider/bookings              | Bearer                 | Requests and bookings for your machines                            |
| GET /provider/bookings/{id}         | Bearer                 | One booking for your machines                                      |
| POST /provider/bookings/{id}/accept | Bearer and CSRF header | Accept a request and reserve a unit                                |
| POST /provider/bookings/{id}/reject | Bearer and CSRF header | Decline a request with a reason                                    |
| POST /provider/bookings/{id}/cancel | Bearer and CSRF header | Cancel an accepted booking (the farmer is refunded in full)        |

### Scheduling

| Method and path                                                | Access                 | Purpose                                                             |
| -------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------- |
| GET /provider/bookings/{id}/assign-options                     | Bearer                 | Units and operators for the assign dialog, marked free or busy      |
| POST /provider/bookings/{id}/assign                            | Bearer and CSRF header | Assign an operator (or yourself), optionally moving to another unit |
| POST /bookings/{id}/reschedule-requests                        | Bearer and CSRF header | Ask the provider to move the booking                                |
| POST /bookings/{id}/reschedule-requests/{rid}/respond          | Bearer and CSRF header | Accept or decline the other party's request to move the booking     |
| POST /provider/bookings/{id}/reschedule-requests               | Bearer and CSRF header | Ask the farmer to move the booking                                  |
| POST /provider/bookings/{id}/reschedule-requests/{rid}/respond | Bearer and CSRF header | Accept or decline the other party's request to move the booking     |
| GET /provider/calendar                                         | Bearer                 | Your units, reserved work and blocked periods (at most 31 days)     |
| GET /operator/jobs                                             | Bearer                 | The operator's upcoming or past jobs                                |
| GET /operator/jobs/{id}                                        | Bearer                 | One job: place, directions, farmer contact while it is yours        |

### Completion

| Method and path                            | Access                 | Purpose                                                                                             |
| ------------------------------------------ | ---------------------- | --------------------------------------------------------------------------------------------------- |
| POST /provider/bookings/{id}/start         | Bearer and CSRF header | Start the job with the farmer's start code (SCHEDULED → IN_PROGRESS)                                |
| POST /provider/bookings/{id}/submit-work   | Bearer and CSRF header | Record the work with before and after photos and the completion code (IN_PROGRESS → WORK_SUBMITTED) |
| POST /bookings/{id}/job-otp                | Bearer and CSRF header | Farmer: get the 6-digit code to tell whoever works the job (`START` or `COMPLETE`)                  |
| POST /operator/jobs/{id}/start             | Bearer and CSRF header | Start the job with the farmer's start code (SCHEDULED → IN_PROGRESS)                                |
| POST /operator/jobs/{id}/submit-work       | Bearer and CSRF header | Record the work with before and after photos and the completion code (IN_PROGRESS → WORK_SUBMITTED) |
| POST /bookings/{id}/confirm-completion     | Bearer and CSRF header | Accept the work and the final bill (WORK_SUBMITTED → COMPLETED)                                     |
| POST /bookings/{id}/dispute                | Bearer and CSRF header | Dispute the work or the bill (WORK_SUBMITTED → DISPUTED, read-only)                                 |
| POST /provider/bookings/{id}/cash-received | Bearer and CSRF header | Record the balance received in cash (payment status CASH_RECORDED)                                  |
| POST /bookings/{id}/confirm-cash           | Bearer and CSRF header | Confirm paying the recorded cash; the booking closes                                                |
| POST /bookings/{id}/dispute-cash           | Bearer and CSRF header | Say the recorded cash was not paid (COMPLETED → DISPUTED, read-only)                                |

**Job codes and photos.** Neither the assigned operator nor the provider can start or close a job without a one-time code from the farmer. The farmer calls `POST /bookings/{id}/job-otp` with `{ "purpose": "START" | "COMPLETE" }` and tells the operator the 6-digit `code` returned; it is shown only in that response (never stored, logged or audited; only a keyed HMAC is kept). A code lasts 15 minutes, allows 5 attempts and works once; asking again replaces it. SMS delivery is a placeholder (`backend/src/modules/job-otp/otp-delivery.ts`). The crew starts with `{ "otp" }` and closes with the usual work fields plus `beforePhotoIds` and `afterPhotoIds` (1 to 5 each, uploaded with purpose `JOB_PHOTO`) and `completionOtp`. The server does not verify that photos are geo-tagged; the form only asks for it. The start and submit-work routes (`/operator/jobs/{id}/...` and `/provider/bookings/{id}/...`) fingerprint their `Idempotency-Key` requests with a keyed HMAC (`SENSITIVE_HMAC_KEYS`) so the code is never hashed in the clear.

### Money

| Method and path        | Access | Purpose                                                                       |
| ---------------------- | ------ | ----------------------------------------------------------------------------- |
| GET /payments/history  | Bearer | Your online payments, refunds and cash payments, newest first                 |
| GET /provider/earnings | Bearer | Completed jobs in a date range (at most 366 days): billed, fee, net, how paid |

### Admin bookings

| Method and path          | Access                            | Purpose                                                     |
| ------------------------ | --------------------------------- | ----------------------------------------------------------- |
| GET /admin/bookings      | Bearer, permission `booking.view` | Bookings in your jurisdiction                               |
| GET /admin/bookings/{id} | Bearer, permission `booking.view` | One booking with payments, crew and completion (no actions) |

### Payments

| Method and path                   | Access                 | Purpose                                                                           |
| --------------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| POST /payments/orders             | Bearer and CSRF header | Get the Razorpay order to pay a booking's advance or balance (reuses an open one) |
| POST /payments/orders/{id}/verify | Bearer and CSRF header | Report Checkout success; the server checks the signature and the payment itself   |
| GET /payments/orders/{id}/status  | Bearer                 | Order and booking payment status (checks an open order with the gateway)          |

### Notifications

| Method and path                 | Access                 | Purpose                          |
| ------------------------------- | ---------------------- | -------------------------------- |
| GET /notifications              | Bearer                 | Your notifications, newest first |
| GET /notifications/unread-count | Bearer                 | Number of unread notifications   |
| POST /notifications/read-all    | Bearer and CSRF header | Mark every notification read     |
| POST /notifications/{id}/read   | Bearer and CSRF header | Mark one notification read       |

### Booking settings

| Method and path             | Access                               | Purpose                      |
| --------------------------- | ------------------------------------ | ---------------------------- |
| GET /admin/settings/booking | Bearer, permission `settings.manage` | Current booking settings     |
| PUT /admin/settings/booking | Bearer, permission `settings.manage` | Replace the booking settings |

### Cancellation rules

| Method and path                                | Access                               | Purpose                                                          |
| ---------------------------------------------- | ------------------------------------ | ---------------------------------------------------------------- |
| GET /admin/cancellation-rules                  | Bearer, permission `settings.manage` | List cancellation rule versions                                  |
| POST /admin/cancellation-rules                 | Bearer, permission `settings.manage` | Publish a cancellation rule version                              |
| GET /admin/cancellation-rules/preview          | Bearer, permission `settings.manage` | Refund % that applies for a cancellation h hours before the slot |
| POST /admin/cancellation-rules/{id}/deactivate | Bearer, permission `settings.manage` | Switch off a current or scheduled rule version                   |

### Master data

| Method and path                                      | Access                               | Purpose                                                                         |
| ---------------------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------- |
| GET /admin/masters/geography/districts               | Bearer, permission `settings.manage` | All districts with mandal and village counts                                    |
| POST /admin/masters/geography/districts              | Bearer, permission `settings.manage` | Add a district                                                                  |
| PATCH /admin/masters/geography/districts/{id}        | Bearer, permission `settings.manage` | Rename, deactivate or reactivate a district                                     |
| GET /admin/masters/geography/districts/{id}/mandals  | Bearer, permission `settings.manage` | A district's mandals, with village counts                                       |
| POST /admin/masters/geography/districts/{id}/mandals | Bearer, permission `settings.manage` | Add a mandal                                                                    |
| PATCH /admin/masters/geography/mandals/{id}          | Bearer, permission `settings.manage` | Rename, deactivate or reactivate a mandal                                       |
| GET /admin/masters/geography/mandals/{id}/villages   | Bearer, permission `settings.manage` | A mandal's villages                                                             |
| POST /admin/masters/geography/mandals/{id}/villages  | Bearer, permission `settings.manage` | Add a village                                                                   |
| PATCH /admin/masters/geography/villages/{id}         | Bearer, permission `settings.manage` | Rename, deactivate or reactivate a village                                      |
| POST /admin/masters/geography/import                 | Bearer, permission `settings.manage` | Bulk load districts, mandals and villages from a CSV (text/csv body)            |
| GET /admin/masters/crops                             | Bearer, permission `settings.manage` | All crops, including inactive ones                                              |
| POST /admin/masters/crops                            | Bearer, permission `settings.manage` | Add a crop                                                                      |
| PATCH /admin/masters/crops/{id}                      | Bearer, permission `settings.manage` | Rename, deactivate or reactivate a crop                                         |
| GET /admin/masters/operations                        | Bearer, permission `settings.manage` | All operations, including inactive ones                                         |
| POST /admin/masters/operations                       | Bearer, permission `settings.manage` | Add an operation                                                                |
| PATCH /admin/masters/operations/{id}                 | Bearer, permission `settings.manage` | Rename, change the default pricing basis, deactivate or reactivate an operation |
| GET /admin/masters/document-types                    | Bearer, permission `settings.manage` | All document types, including inactive ones                                     |
| POST /admin/masters/document-types                   | Bearer, permission `settings.manage` | Add a document type                                                             |
| PATCH /admin/masters/document-types/{code}           | Bearer, permission `settings.manage` | Rename, reorder, deactivate or reactivate a document type                       |
| GET /admin/masters/rejection-reasons                 | Bearer, permission `settings.manage` | All rejection reasons, including inactive ones                                  |
| POST /admin/masters/rejection-reasons                | Bearer, permission `settings.manage` | Add a rejection reason                                                          |
| PATCH /admin/masters/rejection-reasons/{code}        | Bearer, permission `settings.manage` | Rename, reorder, deactivate or reactivate a rejection reason                    |
| GET /admin/masters/categories                        | Bearer, permission `settings.manage` | All service categories with their operations and documents                      |
| POST /admin/masters/categories                       | Bearer, permission `settings.manage` | Add a service category                                                          |
| PATCH /admin/masters/categories/{id}                 | Bearer, permission `settings.manage` | Change a service category, its operations and its required documents            |
