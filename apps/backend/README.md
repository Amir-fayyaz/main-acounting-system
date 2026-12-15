# Backend — Web / REST API

NestJS + TypeScript implementation of the modular monolith (ADR-001, TECH-001).
This package hosts three processes that share one codebase and one configuration
(ADR-001, section 10; ADR-008):

| Process   | Entry                                   | Role                                         |
| --------- | --------------------------------------- | -------------------------------------------- |
| Web/API   | `dist/main.js`                          | REST API, serves HTTP requests               |
| Worker    | `dist/processes/worker/worker.js`       | Consumes and executes queued background jobs |
| Scheduler | `dist/processes/scheduler/scheduler.js` | Enqueues periodic work, promotes due retries |

No business domain is implemented yet — this is the FND-001/FND-002 workspace baseline.

## Layout

```text
src/
├── main.ts                     Web/API process entry point
├── tracing.ts                  OpenTelemetry bootstrap, imported first by every
│                               process entry point (FND-015)
├── bootstrap.ts                Runtime configuration shared by the API and tests
├── app.module.ts               Root module (shared infrastructure + platform endpoints)
├── processes/                  Non-HTTP process entry points (FND-009)
│   ├── worker/                 worker.ts, worker.module.ts, worker-runner.service.ts (FND-007)
│   ├── scheduler/              scheduler.ts, scheduler.module.ts, scheduler-runner.service.ts
│   └── cli/                    cli.module.ts, enqueue-sample-job.ts (local job runs)
├── modules/                    One directory per domain module (see modules/README.md)
│   └── <module>/{domain,application,infrastructure,presentation}
├── shared/                     Shared kernel, framework-free (see shared/README.md)
│   ├── primitives/             Exact decimal (bigint), rounding modes, calendar, validation
│   ├── id/                     EntityId
│   ├── money/                  Currency + Money
│   ├── quantity/               Quantity
│   ├── time/                   BusinessDate + DateTime
│   ├── errors/                 Result, DomainError, the five categories (SHR-002)
│   ├── messaging/              Command / Query / Domain Event contracts (SHR-003)
│   ├── persistence/            Repository, read-port and failure contracts (SHR-004)
│   ├── transaction/            Transaction boundary contract (SHR-005)
│   └── tenant/                 Tenant context scope + message stamping (SHR-007)
└── infrastructure/
    ├── config/                 Typed configuration (.env discovery, validation, redaction)
    ├── logging/                Log-level mapping shared by all processes (nest-log-levels.ts)
    ├── database/               MySQL pool + Drizzle instance + transaction runner (SHR-005)
    ├── redis/                  Redis connection (non-authoritative, TECH-007)
    ├── storage/                Object storage port + MinIO adapter (TECH-008)
    ├── readiness/              Dependency probes behind /api/health/ready
    ├── observability/          Process metrics: registry, HTTP/job/pool/queue collectors (FND-014)
    ├── jobs/                   Background-job infrastructure: queue port + Redis Streams
    │                           adapter, dispatcher, retry policy, idempotency, scheduling,
    │                           sample jobs, trace-context propagation (FND-007, FND-015)
    ├── outbox/                 Transactional outbox: recorder, store, publisher, Redis
    │                           event bus adapter, outbox job/schedule (SHR-006)
    ├── api/                    Cross-cutting REST baseline: versioning, error contract,
    │                           validation, pagination, serialization, OpenAPI (FND-006)
    └── presentation/           Operational + reference endpoints (health, metrics, example)
test/                           HTTP-level (e2e) tests, incl. job integration tests
```

## Business dates

A **business date** is the civil day an instant falls on in the company's
timezone — never its UTC day. Stored dates are always Gregorian `YYYY-MM-DD`
(`src/shared/time/business-date.ts`); Jalali (`src/shared/time/jalali-calendar.ts`)
is a conversion and period-bounds helper over them, not a separate storage
format.

The default timezone is `Asia/Tehran` (`DEFAULT_BUSINESS_TIME_ZONE`); a domain
with a different one passes the IANA name explicitly. Nothing consults the
server's `TZ` or locale, so the same instant is the same business date on every
host. Because Tehran is UTC+03:30 (no daylight saving since 2022), midinstants
straddle days:

```ts
businessDateFromMillis(Date.parse('2026-03-20T20:30:00.000Z')).toIsoString();
// => '2026-03-21'  — midnight that ends 1404 and begins Nawruz 1405-01-01
// One millisecond earlier is '2026-03-20' (1404-12-29), and the same instant
// is '2026-03-20' under an explicit 'America/Los_Angeles' timezone.
```

## Fiscal periods (FIS-001)

Each company owns fiscal years and their twelve Jalali-month periods. Every
financial write must pass the accounting module's `PeriodGuard` before it is
persisted; no module compares dates to period boundaries itself.

### Guard contract

```ts
import {
  PERIOD_GUARD,
  type PeriodGuard,
  type PostablePeriod,
  PeriodClosedError,
  PeriodNotDefinedError,
} from '../../accounting/public-api.js';

interface PeriodGuard {
  assertPostable(tenant: EntityId | string, date: Date | BusinessDate): Promise<PostablePeriod>;
}

interface PostablePeriod {
  readonly id: string; // store this on the financial operation
  readonly fiscalYearId: string;
  readonly sequence: number; // 1..12
  readonly startDate: string; // inclusive Gregorian YYYY-MM-DD
  readonly endDate: string;
}
```

Call it inside the **same transaction boundary** as the write (FIS-BR-10):

```ts
return this.boundary.execute(async () => {
  const period = await this.periodGuard.assertPostable(command.tenantId, command.postingDate);
  const document = AccountingDocument.create({ ...command, fiscalPeriodId: period.id });
  await this.documents.add(document);
  return Result.ok(toView(document));
});
```

`assertPostable` resolves the period with `SELECT … FOR SHARE`. Because the
read sits in the caller's transaction, a concurrent close waits for the posting
to commit, and a posting that starts after the close sees `closed` and is
refused. The guard returns the period (so its id can be stored) and never
guesses another period when the date does not match.

### Calendar rule (DEC-04)

Dates are stored **Gregorian only**, as inclusive `YYYY-MM-DD` values. Jalali is
a pure conversion and period-bounds helper (`shared/time/jalali-calendar.ts`),
not a second storage format. Period boundaries are the Jalali months: 31 days
for months 1–6, 30 for 7–11, and 29 or 30 for Esfand in a leap year.

A JavaScript `Date` is an instant, so the guard assigns it to its **business
date** — the day it falls on in `Asia/Tehran` (`DEFAULT_BUSINESS_TIME_ZONE`) —
never to its UTC day. `2026-04-20T20:29:59.999Z` is still `1405-01-31` (period 1
of 1405); `2026-04-20T20:30:00.000Z` is `1405-02-01` (period 2).

### Error codes

`PERIOD_NOT_DEFINED` and `PERIOD_CLOSED` are `BUSINESS_RULE` domain errors and
map to HTTP **422** while their codes are preserved in the response:

| Code                          | HTTP | Meaning                                                     |
| ----------------------------- | ---- | ----------------------------------------------------------- |
| `PERIOD_NOT_DEFINED`          | 422  | The date is in no fiscal year/period of the company.        |
| `PERIOD_CLOSED`               | 422  | The period exists but is closed and refuses new operations. |
| `FISCAL_YEAR_OVERLAP`         | 409  | The year shares at least one day with an existing year.     |
| `FISCAL_YEAR_LABEL_DUPLICATE` | 409  | The label is already used by another year.                  |
| `FISCAL_YEAR_INVALID_RANGE`   | 400  | Start is not strictly before end.                           |
| `FISCAL_PERIOD_NOT_FOUND`     | 404  | The period id is not a period of the company.               |
| `FISCAL_YEAR_NOT_FOUND`       | 404  | The year id is not a year of the company.                   |
| `FISCAL_PERIOD_NOT_OPEN`      | 422  | Only an open period can become active.                      |
| `PERIOD_STATE_INVALID`        | 409  | Invalid transition (close/reopen/active-period rules).      |
| `REOPEN_REASON_REQUIRED`      | 400  | Reopening requires a non-empty reason.                      |

The module-level consumer guide, including the full usage example, is
`src/modules/accounting/README.md`.

## Items (INV-001)

The inventory module contains the item domain model, persistence adapter,
and in-memory test double. V1 units are `piece`, `kilogram`, `gram`, `meter`,
`liter`, `box` and `pack`, defined once in
`src/modules/inventory/domain/value-objects/unit-of-measure.ts`. An item's unit
is fixed at creation; `assertUnitUnchanged` refuses changes with
`ITEM_UNIT_IMMUTABLE`.

### Persistence (INV-001.2)

The `items` table (`drizzle/0010_eminent_thunderbird.sql`) carries:

- **Unique constraints:** `(tenant_id, code)` and `(tenant_id, barcode)` —
  MySQL treats `NULL` as distinct, so multiple items without a barcode are
  allowed while any two items with the same barcode conflict.
- **CHECK constraints:** `status IN ('active','inactive')` and
  `unit IN ('piece','kilogram','gram','meter','liter','box','pack')` — VARCHAR
  - CHECK (not ENUM) so invalid values produce deterministic
    `ER_CHECK_CONSTRAINT_VIOLATED` (3819).
- **Indexes:** `(tenant_id, normalized_name)` for tenant-scoped search,
  `(tenant_id, status)` for status filtering.
- **Optimistic concurrency:** `revision INT` column; the adapter's update is a
  compare-and-swap (`WHERE revision = expected`), stale writes get
  `PersistenceError(CONFLICT)`.

Collations: `code` → `utf8mb4_0900_as_ci` (case-insensitive, accent-sensitive),
`barcode`/`normalized_name` → `utf8mb4_bin` (binary, case-significant).

The adapter translates MySQL `ER_DUP_ENTRY` into
`PersistenceError(CONFLICT)` with `ItemCodeDuplicateError` or
`ItemBarcodeDuplicateError` as cause; `ER_CHECK_CONSTRAINT_VIOLATED` into
`REJECTED`. Driver text never leaks (`PersistenceError.toJSON` excludes cause).

Persian search uses the shared normalizer (`normalizePersianSearch`) from
`shared/text/persian-search.ts`. Ranking: exact → prefix → contains.
Prefix search uses the B-tree index; contains is a tenant-filtered scan.

Teardown: integration tests delete only their own rows; never drop tables
or touch the migration journal.

### Domain rules (INV-001.1)

Creation requires the existing items and an injected normalization policy.
Codes and present barcodes must be unique within the tenant, including inactive
items. A matching normalized name returns a `possibleDuplicate` outcome and
requires explicit confirmation before creation. Tenant identity and all times
are explicit domain inputs. Deactivation preserves the record; `assertActive`
refuses new operations on an inactive item with `ITEM_INACTIVE`.

### Lookup contract for other modules (INV-001.3)

Purchase, stock movements and the invoice agent resolve an item only through
the inventory module's published contract (`src/modules/inventory/public-api.ts`):

```ts
import { ItemLookupService, type ItemLookupPort } from '../inventory/public-api.js';

const result = await lookup.resolveActive(tenantId, itemId);
// Ok:   { id, code, name, unit }
// Fail: ITEM_NOT_FOUND (unknown/malformed id or another tenant's item)
//       ITEM_INACTIVE  (exists in this tenant but is inactive)
```

`FindSimilarItemsUseCase` / `FindSimilarItemsQuery` are also published there for
AGT-003 matching. Results are ranked exact normalized match -> prefix ->
contains, ties broken by item code, bounded by `limit` (default 10, max 50).

### Item API (INV-001.4)

All routes are nested under the verified tenant
(`/api/v1/tenants/:tenantId/items`). Tenant identity comes from the route and
membership only; a `tenantId` in the body or query is rejected by the global
validation whitelist as `400 VALIDATION_FAILED`.

| Method & path                    | Capability    | Result                                            |
| -------------------------------- | ------------- | ------------------------------------------------- |
| `POST /items`                    | `item.manage` | `201 { status: 'created', item }` or `200` review |
| `GET /items`                     | `item.read`   | paginated list; `search` text and `status` filter |
| `GET /items/units`               | `item.read`   | paginated system unit codes                       |
| `GET /items/:itemId`             | `item.read`   | item representation                               |
| `PATCH /items/:itemId`           | `item.manage` | updated item; requires `expectedRevision`         |
| `POST /items/:itemId/deactivate` | `item.manage` | inactive item; requires `expectedRevision`        |
| `POST /items/:itemId/activate`   | `item.manage` | active item; requires `expectedRevision`          |

- **Possible duplicate is not an error.** When the normalized name matches an
  existing item and `confirmDuplicate` is absent/false, `POST /items` returns
  `200 { status: 'possible_duplicates', duplicates: [{ id, code, name, normalizedName, barcode }] }`
  and creates nothing. Retrying with `confirmDuplicate: true` creates the item.
- **Hard conflicts are errors.** Duplicate code/barcode is `409` with
  `ITEM_CODE_DUPLICATE` / `ITEM_BARCODE_DUPLICATE`. Invalid unit is
  `400 ITEM_UNIT_INVALID`. Sending a different `unit` on update is
  `422 ITEM_UNIT_IMMUTABLE`. Missing item is `404 ITEM_NOT_FOUND`. Lifecycle
  repeats are `422 ITEM_ALREADY_ACTIVE` / `ITEM_ALREADY_INACTIVE`, and stale
  revisions are `409 CONFLICT`.
- **Search** normalizes Persian/Arabic letter variants, digit variants, ZWNJ and
  extra spaces, so `کاغذ A4` is found by `كاغذ A4` and `کاغذ  a4`.
- **No deletion endpoint.** An item is deactivated and remains readable.
- Every write is audited (`item.create`, `item.update`, `item.deactivate`,
  `item.activate`); the actor comes from the verified request context, never the
  body. `item.read` and `item.manage` are registered in the permission catalog.

See `src/modules/inventory/README.md` for the domain decisions, persistence
notes, and the reusable fixture at `test/support/item-fixture.ts`.

## Commands

```bash
pnpm --filter @accounting-saas/backend dev        # API watch mode (nest start --watch)
pnpm --filter @accounting-saas/backend dev:worker      # Worker watch mode
pnpm --filter @accounting-saas/backend dev:scheduler   # Scheduler watch mode
pnpm --filter @accounting-saas/backend build      # compile to dist/
pnpm --filter @accounting-saas/backend start      # run the compiled API
pnpm --filter @accounting-saas/backend start:worker      # run the compiled Worker
pnpm --filter @accounting-saas/backend start:scheduler   # run the compiled Scheduler
pnpm --filter @accounting-saas/backend typecheck  # tsc --noEmit
pnpm --filter @accounting-saas/backend lint
pnpm --filter @accounting-saas/backend test       # all tests (unit + HTTP)
pnpm --filter @accounting-saas/backend test:e2e   # HTTP-level tests only
pnpm --filter @accounting-saas/backend test:cov   # coverage
pnpm --filter @accounting-saas/backend test:timezones  # Jalali suite under UTC/Tehran/LA server TZ

# Background jobs (FND-007)
pnpm --filter @accounting-saas/backend job:enqueue <type> [payload-json]

# Development/test dataset (DEV-001): development and test only, idempotent
pnpm seed                    # root-level alias for the backend seed command
pnpm --filter @accounting-saas/backend seed
REDIS_INTEGRATION=1 pnpm --filter @accounting-saas/backend test   # + Redis-backed job tests

# Transaction boundary and transactional outbox against a real MySQL server (SHR-005, SHR-006)
MYSQL_INTEGRATION=1 pnpm --filter @accounting-saas/backend test   # + MySQL-backed transaction & outbox tests

# Rate limiting on authentication endpoints (SEC-001)
REDIS_INTEGRATION=1 pnpm --filter @accounting-saas/backend test   # + Redis-backed rate-limit tests
```

From the repository root, `pnpm dev`, `pnpm typecheck`, `pnpm lint` and `pnpm test`
run the whole workspace, and `pnpm verify` runs the complete baseline verification
(Typecheck → Lint → Format check → Tests → Build) — the same command CI executes.

## Runtime and module system

The backend is an **ESM** package (`"type": "module"`, TypeScript `nodenext`). NestJS 12
packages are ESM-only, so CommonJS output cannot load them. Relative imports therefore
carry an explicit `.js` extension (`import { AppModule } from './app.module.js'`), which
is what Node resolves at runtime.

Tests run on **Vitest**, not Jest, because Vitest resolves and executes ESM natively.
SWC compiles the test sources (`unplugin-swc`) so that `emitDecoratorMetadata` is
available for Nest's dependency injection.

## Configuration

The environment is read in exactly one place — `src/infrastructure/config/` — and is
consumed everywhere else as a typed object. `process.env` outside that directory (and
outside `apps/frontend/lib/env.ts`) is a lint error, so the boundary is enforced
mechanically rather than by review.

**Values.** Everything the process needs is declared in the repository-root
`.env.example`, with `cp .env.example .env` enough for local development. Loading is
owned by `dotenv.ts` and runs in this order: repository-root `.env`, then
`apps/backend/.env`, then the real process environment — later sources win, and a
value already present in the process is never overwritten by a file. There is no
second mechanism: `@nestjs/config` was removed in favour of `dotenv` read directly.

**Validation** (`configuration.ts`) is fail-fast and framework-free, so the HTTP, worker
and scheduler processes call the same function:

- every invalid value is collected and reported together, each message naming the
  variable and never echoing its value;
- `NODE_ENV` must be one of `development`, `test`, `production`; `LOG_LEVEL` one of
  `debug`, `info`, `warn`, `error`; `LOG_FORMAT` one of `json`, `pretty`;
- `MYSQL_PASSWORD`, `MINIO_ACCESS_KEY` and `MINIO_SECRET_KEY` are mandatory when
  `NODE_ENV=production` and optional in development/test, so a fresh checkout boots
  and `GET /api/health/ready` reports the missing dependency instead;
- `main.ts` loads and validates before `NestFactory.create`, so an invalid value stops
  the process before anything is half-started, with a non-zero exit code.

**Secrets** never appear in logs, error output or health responses: `secrets.ts`
exposes a redactor bound to the known secret environment keys, and it is applied to
startup failures, dependency-probe errors and connection warnings. No secret is ever
committed or baked into an image (Engineering Principles, rule 10).

**Grouping.** `configuration.types.ts` groups the values into `environment`
(identification plus the derived `isDevelopment`/`isTest`/`isProduction` flags),
`runtime` (`SERVICE_NAME`), `http`, `database`, `redis`, `storage`, `logging`
(`LOG_LEVEL`, `LOG_FORMAT` — see [Logging](#logging-fnd-011)), `jobs` (`WORKER_CONCURRENCY`, `WORKER_MAX_ATTEMPTS` — reserved for
the worker process, ADR-008), `scheduler` (`SCHEDULER_INTERVAL_MS`) and `outbox`
(`OUTBOX_BATCH_SIZE`, `OUTBOX_MAX_ATTEMPTS`, `OUTBOX_RETRY_*`,
`OUTBOX_PUBLISH_INTERVAL_MS` — the publication contract of SHR-006), and
`systemAdmin` (`SYSTEM_ADMIN_ENABLED`, `SYSTEM_ADMIN_EMAIL`,
`SYSTEM_ADMIN_PASSWORD`, `SYSTEM_ADMIN_DISPLAY_NAME` — the Product Owner
bootstrap contract, see
[Product Owner bootstrap and development/test seeding](#product-owner-bootstrap-and-developmenttest-seeding-dev-001)).

The database pool, the Redis connection and the MinIO client are all created
without opening a connection, so the API process starts even when the
infrastructure is not running yet; `GET /api/health/ready` reports the actual
state of each dependency. Start the local dependencies with `pnpm infra:up` from
the repository root.

## Rate limiting (SEC-001)

Authentication endpoints are protected by a Redis-backed fixed-window rate
limiter, enforced by `RateLimitGuard` via the `@RateLimit` decorator on each
route. The guard is applied to the authentication controller only — it is not
global.

| Endpoint                     | Policy                                      |
| ---------------------------- | ------------------------------------------- |
| `POST /api/v1/auth/sign-in`  | Per client IP and per identity hint (email) |
| `GET /api/v1/auth/session`   | Per client IP                               |
| `POST /api/v1/auth/sign-out` | Per client IP                               |

Default window and thresholds (overridable via environment variables):

| Key                                | Default | Meaning                                   |
| ---------------------------------- | ------- | ----------------------------------------- |
| `RATE_LIMIT_AUTH_WINDOW_MS`        | `60000` | Fixed window length, in milliseconds      |
| `RATE_LIMIT_AUTH_MAX_PER_IP`       | `20`    | Max attempts per client IP per window     |
| `RATE_LIMIT_AUTH_MAX_PER_IDENTITY` | `5`     | Max attempts per identity hint per window |

When a limit is exceeded, the endpoint responds with HTTP **429** and the
standard API error contract:

```json
{
  "error": {
    "code": "RATE_LIMITED",
    "category": "client",
    "message": "Rate limit exceeded for scope \"auth.sign-in\". Try again later.",
    "correlationId": "..."
  }
}
```

Throttled responses also carry `Retry-After`, `X-RateLimit-Limit`,
`X-RateLimit-Remaining` and `X-RateLimit-Reset` headers.

The limiter **fails closed**: when Redis is unavailable, authentication
attempts are refused with the same 429 error contract rather than being
allowed through. No credential value (password, email, token) is logged or
persisted by the limiter — only a hashed form of the subject is used as the
Redis bucket key, and throttled requests are logged with scope, window and
correlation id only.

## Account lockout (SEC-002)

Rate limiting protects the endpoint; lockout protects the **account**. They are
complementary and run side by side: an attacker who spreads attempts across many
source addresses still hits a bounded window for the specific account they are
targeting.

The `User` aggregate carries the durable security state — `failedAuthAttempts`
and an optional `lockedUntil` — persisted with the user record. It is separate
from the lifecycle status: `status` is an administrator's decision, a lockout is
a security outcome driven by failures.

| Key                        | Default  | Meaning                                           |
| -------------------------- | -------- | ------------------------------------------------- |
| `AUTH_LOCKOUT_THRESHOLD`   | `5`      | Consecutive failed attempts that lock the account |
| `AUTH_LOCKOUT_DURATION_MS` | `900000` | How long the lockout lasts (15 minutes)           |

Both are validated fail-fast and must be positive integers, so no configuration
can turn the lockout into "never lock" or "lock for no time".

Behavior:

- A wrong password increments the counter; reaching the threshold sets
  `lockedUntil = now + AUTH_LOCKOUT_DURATION_MS`, records `UserAccountLocked` in
  the audit trail and emits one structured log line (threshold, duration,
  correlation id — never a credential).
- A locked account is refused **before** any password comparison, with the
  standard error contract:

```json
{
  "error": {
    "code": "ACCOUNT_LOCKED_OUT",
    "category": "client",
    "message": "This account is temporarily unavailable. Try again later or reset the password.",
    "correlationId": "..."
  }
}
```

HTTP status is **401** (not 403/423), and the answer is identical whether the
supplied secret was right or wrong — the lockout never becomes an account
enumeration oracle. Neither the threshold nor the remaining lockout time is
disclosed.

- An attempt on an already-locked account does not extend the window; it records
  `LockedOutAccountTargeted` and one structured log line.
- A successful sign-in clears the counter and the lockout in the same
  transaction that creates the session, so a success can never leave the failures
  that preceded it counted.
- A locked user is refused even with a valid, unexpired session: session
  validation reads the same aggregate state, so a lockout that only affected new
  sign-ins would not be a lockout.
- Lifecycle refusals (inactive account) do **not** increment the counter, so an
  administrator's decision cannot lock an account out of its own recovery path.

Today an account leaves a lockout only by waiting out `AUTH_LOCKOUT_DURATION_MS`.
The administrative unlock capability is intentionally out of scope for SEC-002;
when it lands, it will clear `failedAuthAttempts` and `lockedUntil` through the
same aggregate operation a successful sign-in uses. No credential value is
stored in, or logged by, the lockout state.

## Logging (FND-011)

Every process writes through one contract, `Logger` in
`src/infrastructure/logging/logger.ts`. It is the only logging interface the code
is allowed to depend on: `debug`, `info`, `warn`, `error`, each taking a message
and optional `LogFields`. No module imports an adapter, and no module chooses a
format.

**One line, one object.** In `LOG_FORMAT=json` a line is a single JSON object
terminated by `\n`, written to `stdout` for `debug`/`info` and to `stderr` for
`warn`/`error`:

```json
{
  "timestamp": "2026-10-13T09:22:34.673Z",
  "level": "info",
  "service": "backend",
  "message": "HTTP request completed",
  "correlationId": "abc-123",
  "tenantId": "tenant-42",
  "userId": "user-7",
  "error": { "name": "Error", "message": "...", "category": "technical" },
  "detail": { "method": "GET", "path": "/api/health", "status": 200 }
}
```

`timestamp`, `level`, `service` and `message` are always present; `correlationId`,
`tenantId`, `userId`, `error` and `detail` are present when they apply. An error is
never serialized as an `Error` instance — it is reduced to `{ name, message,
category? }`, so the aggregator never receives a driver object.

**Context follows the async chain.** Nothing is threaded through signatures:

| Field           | Source                                                                           |
| --------------- | -------------------------------------------------------------------------------- |
| `correlationId` | `LogContext`, established by the HTTP correlation middleware (or a job's own id) |
| `tenantId`      | `TenantScope`, the boundary that authorised the work                             |
| `userId`        | `ActorScope`, the authenticated principal of the request                         |
| `service`       | `SERVICE_NAME` of the process                                                    |

An explicit field on a call always wins over the ambient one, and the scope is
visible only inside the work it wraps — two concurrent requests never see each
other's ids. NestJS's own output (bootstrap, module init, uncaught errors) is
routed through the same logger by `NestLoggerBridge`, so a framework line has the
same shape and the same redaction.

**Redaction.** Every string a line carries — message, error message and every
value inside `detail`, at any depth — passes through the process secret redactor
(`SECRET_REDACTOR`), the same one built from `MYSQL_PASSWORD`,
`MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` and the other secret keys. A credential is
therefore scrubbed by identity rather than by field name, and a malformed or
cyclic value is cut (`[circular]`, `[too deep]`) instead of crashing the process.
Logging never throws: a failed write cannot fail the request it was observing.

**Configuration.**

| Key          | Values                           | Default                                            | Meaning                                                          |
| ------------ | -------------------------------- | -------------------------------------------------- | ---------------------------------------------------------------- |
| `LOG_LEVEL`  | `debug`, `info`, `warn`, `error` | `info`                                             | Lowest severity that is written                                  |
| `LOG_FORMAT` | `json`, `pretty`                 | `json` in production, `pretty` in development/test | Output shape only — never which fields or whether redaction runs |

Both are validated fail-fast with the rest of the configuration. `pretty` prints
the same fields as a readable line for local development and tests; the choice is
made once at process bootstrap and no call site can see it.

**What is preserved.** Behaviour did not change with the shape: `ApiExceptionFilter`
still logs a 5xx with its (redacted) stack and still does not log a 4xx, and
`NestJobLogger` still emits the same `detail` fields (`jobId`, `type`, `attempt`,
`maxAttempts`, `correlationId`, `status`, `durationMs`, failure category), now
inside the structured line.

A log line is **not** an audit record: the durable, queryable trail belongs to
AUD-001, and nothing in this layer writes to the database. Metrics, tracing and
log aggregation are explicitly out of scope.

## Endpoints

Operational endpoints only — no business rule lives here (ADR-002, section 16),
and they follow the same REST style as every other controller (ADR-013).

| Method | Path                | Purpose                                                                                                     |
| ------ | ------------------- | ----------------------------------------------------------------------------------------------------------- |
| GET    | `/api/health`       | **Liveness.** The process is running. Dependency-free: a stopped MySQL never makes a healthy API look dead. |
| GET    | `/api/health/ready` | **Readiness.** Probes MySQL, Redis and object storage in parallel; 200 when all are up, 503 otherwise.      |
| GET    | `/api/metrics`      | **Metrics.** Prometheus text exposition of the process and its technical performance (FND-014).             |

```jsonc
// GET /api/health → 200
{ "status": "ok", "service": "backend", "environment": "development", "timestamp": "2026-09-29T09:22:34.673Z" }

// GET /api/health/ready → 200 (503 returns exactly the same shape when not ready)
{
  "status": "ready",
  "checks": [
    { "name": "database", "status": "up", "latencyMs": 24 },
    { "name": "redis", "status": "up", "latencyMs": 20 },
    { "name": "object-storage", "status": "up", "latencyMs": 18 }
  ]
}
```

Contract notes:

- A down dependency reports `"status": "down"` plus a closed `"reason"` —
  `timeout` or `unavailable`. Driver text, hostnames, connection strings and
  credentials are **never** serialized: the redacted detail goes to the server
  log instead (06-security-engineering — error output must not disclose
  internals). A failed dependency is reported, never crashes the process
  (ADR-015, section 9 — liveness and readiness stay separate).
- Both endpoints answer with `Cache-Control: no-store` and only in-memory work
  plus bounded parallel probes (3s timeout), so repeated polling from Compose
  health checks or the frontend panel stays cheap.
- Docker Compose binds the `backend` container's single health state to
  **readiness** (`/api/health/ready`); use `/api/health` where only "the process
  is alive" is meant.

## Metrics (FND-014)

The process exposes a Prometheus scrape endpoint, `GET /api/metrics`, served by
`MetricsController` (`src/infrastructure/presentation/metrics/`) from the one
registry the `MetricsService` (`src/infrastructure/observability/`) owns. It
follows the health endpoint's conventions: a `VERSION_NEUTRAL` operational path
under the `/api` prefix, and `Cache-Control: no-store` so no proxy serves a
stale scrape.

**It is not anonymous (FND-016).** A monitoring system holds no user identity,
so it is marked `@Public()` — the identity authorization boundary does not
apply — but the deny-by-default rule of ADR-010 does: `MetricsTokenGuard`
requires a valid `METRICS_TOKEN` bearer credential on every request, because
the exposition discloses route names and traffic patterns. A production
process refuses to boot without a configured token (fail-fast in the
configuration validation); a development process without one simply refuses
every scrape. The comparison is constant-time (SHA-256 + `timingSafeEqual`),
and the token never appears in an error body, a log line or the exposition.

The exposition is **technical only**: counters, gauges and histograms about the
process and its infrastructure. No business value, tenant data, credential or
connection detail is ever exported — the integration test proves it against the
configured secrets.

### What is exported

| Metric                           | Type      | Labels                              | Meaning                                                                                                                                                                                                                        |
| -------------------------------- | --------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nodejs_*`, `process_*`          | various   | —                                   | Standard Node.js process metrics (memory, event loop lag, active handles, GC).                                                                                                                                                 |
| `http_request_duration_seconds`  | histogram | `method`, `route`, `status_code`    | HTTP request duration. `route` is the **matched route pattern** (`/api/v1/examples/:id`), never the raw URL, so label cardinality is bounded by the endpoint catalog; a request that matched no route is `unmatched`.          |
| `job_execution_duration_seconds` | histogram | `job_name`, `status`                | Background job attempt duration, recorded by `JobDispatcher`; a retry and a terminal failure are both `failure`.                                                                                                               |
| `job_queue_depth`                | gauge     | —                                   | Job envelopes waiting in the Redis stream, read at scrape time through the queue port (`JobQueueDepthBinder`).                                                                                                                 |
| `outbox_pending_events`          | gauge     | —                                   | Outbox records not yet published (`pending`, `retrying` or claimed `publishing`), read at scrape time by the outbox infrastructure (`OutboxMetricsBinder`, FND-017); the `OutboxStore` port gains no count method for metrics. |
| `database_pool_connections`      | gauge     | `state` (`active`/`idle`/`waiting`) | MySQL pool state: in-use, free and queued-waiting connections, read from the pool accounting at scrape time.                                                                                                                   |

### How it is wired

- The `MetricsInterceptor` is a global API convention, registered in
  `bootstrap.ts` together with the other conventions, so every request is timed
  and counted without any controller opting in.
- The `JobDispatcher` records through the `JOB_METRICS` port
  (`src/infrastructure/jobs/job-metrics.ts`); the jobs module binds it to the
  metrics layer, and a no-op default keeps the dispatcher usable without one.
- Every process (API, Worker, Scheduler) imports `MetricsModule` and collects;
  only the API process serves the endpoint, from
  `MetricsEndpointModule`.
- Distributed tracing (OpenTelemetry) is explicitly out of scope for FND-014.

### Local monitoring stack (FND-017)

The local Prometheus/Grafana/Alertmanager stack lives in
`infrastructure/observability/` under the Compose profile `observability` — it
never starts with the plain `docker compose up -d`; start and stop it with
`pnpm obs:up` / `pnpm obs:down`. It scrapes `backend:3000/api/metrics` with the
`METRICS_TOKEN` bearer token, rendered at start-up from `.env` into a
git-ignored file; the scrape target is UP only while this process answers, so
`up{job="backend-metrics"} == 0` is the readiness-down alert (`/api/health/ready`
stays the Compose healthcheck's job — Prometheus cannot parse its JSON body).
The alert rules (5xx rate, scrape target down, job failure rate, queue-depth
growth, outbox lag, pool waiters) and their meaning are documented in
`infrastructure/README.md`; every rule is covered by a `promtool` test that
runs in CI.

## Distributed tracing (FND-015)

Every process exports OpenTelemetry traces to an external OTLP/HTTP collector
(Tempo, Jaeger, …). The collector itself is external infrastructure and out of
scope; the exporter posts to `<OTEL_EXPORTER_OTLP_ENDPOINT>/v1/traces`.

### Bootstrap

`src/tracing.ts` is the OTel bootstrap, imported **first** (before any other
import) by `main.ts`, `processes/worker/worker.ts` and
`processes/scheduler/scheduler.ts`. The auto-instrumentations patch the HTTP,
Express, Nest, MySQL2 and Redis modules at require time, so the SDK must start
before the framework is loaded — a late start silently misses every span.

What is wired per process:

- `NodeSDK` with an `AsyncLocalStorageContextManager`, so trace context flows
  the same way `LogContext`, `TenantScope` and the transaction boundary do.
- Auto-instrumentations (exported by `buildInstrumentations()`): HTTP
  (server + client), Express and NestJS (route spans), **MySQL2** — the driver
  Drizzle actually uses; the issue's "PostgreSQL" wording translates to it —
  and **Redis** (node-redis via `instrumentation-redis`; the issue's "ioredis"
  wording translates to the client in use).
- An `OTLPTraceExporter` pointed at the configured collector, plus SIGTERM /
  SIGINT flush hooks so a graceful stop does not lose the last spans.

### Configuration

| Key                           | Meaning                                 | Default                                                                                                                                   |
| ----------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `TRACING_ENABLED`             | Whether the SDK starts in this process. | `true` only in production; off in development/test                                                                                        |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Base URL of the OTLP/HTTP collector.    | **Required when `TRACING_ENABLED=true`** (FND-016) — tracing that silently exports nowhere is a boot-time validation error, not a default |

Both go through the shared validation layer (`loadConfiguration`), like every
other key: an unset endpoint while tracing is on, or a non-HTTP(S) endpoint,
stops the process at boot instead of silently dropping every span. Setting
`TRACING_ENABLED=false` (or leaving it unset in dev) leaves the API at its
no-op defaults and boots the application exactly as before this file existed.

### Correlation alignment

The documented precedence rule (FND-016), applied consistently by
`correlation-id.ts`, `LogContext` and the job envelope:

- A caller-supplied `x-correlation-id` **wins** and stays the correlation id
  everywhere (response echo, log lines, job payloads) — it is explicit
  upstream intent.
- The OpenTelemetry trace id is recorded **alongside** it (`LogContext`'s
  `traceId` field, emitted as a `traceId` field on every structured log
  line), never instead of it, so an upstream correlation id and a trace can
  both be followed.
- Without a caller header, the trace id **is** the correlation id, so the two
  ids coincide and a trace is found from a log and the other way around.
- With neither, a fresh UUID is generated.

### Background-job propagation

A job crosses a process boundary (Redis stream), so its trace context must be
serialized, not inherited:

- `JobEnqueuer.enqueue` captures the W3C `traceparent` of the producing span
  into the envelope (`traceContext`, `src/infrastructure/jobs/job-tracing.ts`).
- The Worker (`worker-runner.service.ts`) extracts it and runs the dispatch
  inside a span **linked** to that context — a link, not a parent, because the
  producing span has already ended. The envelope's `correlationId` becomes the
  ambient `LogContext` id for the handler's log lines, with the producing
  trace id recorded alongside it (the same precedence rule as HTTP, FND-016).

A malformed or missing `traceparent` costs the link, never the job.

## REST API and OpenAPI baseline (FND-006)

The API conventions are installed once, in `bootstrap.ts`, so no module
configures them per controller (full reference:
`docs/product/v1/11-engineering/13-api-conventions.md`).

- **Base route and versioning.** Global prefix `/api` plus URI versioning with
  default version `1`. A business endpoint is `/api/v1/<resource>`; a controller
  declares a plain `@Controller('<resource>')` and never a version segment.
  Operational endpoints are `VERSION_NEUTRAL` and stay at `/api/health`.
- **Validation.** One global validation pipe rejects unknown properties,
  transforms the request into its DTO and returns per-field detail. It does not
  replace a domain invariant.
- **Errors.** Every failure leaves in the standard contract
  `{ error: { code, category, message, correlationId, details? } }`, produced by
  a global exception filter. A 5xx never contains a stack trace or the exception
  message; the detail is logged server-side, redacted. A business failure is a
  `DomainError` subclass from `src/shared/errors/` (thrown by domain/application)
  and maps to `422` with category `domain`.
- **Pagination.** List endpoints reuse `PaginationQueryDto` (`page`/`limit`) and
  return `{ data, meta: { page, limit, total, totalPages } }`.
- **Serialization.** UUID ids, ISO-8601 UTC date-times, `YYYY-MM-DD` calendar
  dates, money as `{ amount: "<decimal string>", currency }`, enums as strings
  and nullable fields present with `null` (helpers in
  `infrastructure/api/serialization/`).
- **OpenAPI.** The document is generated from the running app and served in
  development and test only:

| Resource     | URL                                   |
| ------------ | ------------------------------------- |
| Swagger UI   | `http://localhost:3000/api/docs`      |
| OpenAPI JSON | `http://localhost:3000/api/docs-json` |
| OpenAPI YAML | `http://localhost:3000/api/docs-yaml` |

### Identity authentication endpoints (IAM-005, IAM-008)

The `auth` resource is public: sign-in is how an identity is established, and
sign-up is how an identity **and** its credential come to exist.

| Method | Path                    | Purpose                                                                                                           |
| ------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/v1/auth/sign-in`  | Verify the credentials and establish a bearer session (`201`; `401` on any credential failure)                    |
| GET    | `/api/v1/auth/session`  | Validate the presented bearer token and return the principal (`200`)                                              |
| POST   | `/api/v1/auth/sign-out` | Invalidate the presented session (`204`)                                                                          |
| POST   | `/api/v1/auth/sign-up`  | Register a user identity **and** its sign-in credential, atomically (`201`; `409` duplicate email, `400` invalid) |

Contract notes for sign-up (IAM-008):

- The request is `{ displayName, email, password }` and nothing else — no
  tenant, membership, role or permission is accepted, because a successful
  sign-up creates a user identity plus the ability to sign in and grants
  nothing else.
- The response is the public user shape (`id`, `displayName`, `email`,
  `status`, `revision`, `createdAt`, `updatedAt`) — never a password, a
  password hash or any credential record.
- The password is validated against the domain policy and stored **only** as a
  salted scrypt hash through the approved hashing port; it is never logged,
  echoed or serialized (06-security-engineering).
- Registration is atomic (SHR-005): the user is created through the existing
  User Management boundary (IAM-002) and the credential through the existing
  Authentication boundary (IAM-005), inside one transaction, so a claimed
  email or a refused credential leaves no user behind. Duplicate emails get
  the same `409` conflict contract the user resource uses; the uniqueness is
  also enforced by the database unique key, not only by the pre-check.
- The registration facts are recorded through the existing homes — `UserCreated`
  in the transactional outbox (SHR-006) and `user.credential_changed` in the
  central audit trail (AUD-001). Sign-up invents no third audit or logging
  mechanism, and no audit record carries a secret.

### Rate limiting (SEC-001)

Authentication endpoints are protected by a Redis-backed sliding/fixed-window rate
limiter applied per-route via `@RateLimit` and `RateLimitGuard`.

**Protected endpoints:**

| Method | Path                    | Policy                                              |
| ------ | ----------------------- | --------------------------------------------------- |
| POST   | `/api/v1/auth/sign-in`  | Per IP (`maxPerIp`) and per identity hint (`email`) |
| GET    | `/api/v1/auth/session`  | Per IP only                                         |
| POST   | `/api/v1/auth/sign-out` | Per IP only                                         |

**Defaults (no default allows unlimited attempts):**

| Key                                | Default | Purpose                                       |
| ---------------------------------- | ------- | --------------------------------------------- |
| `RATE_LIMIT_AUTH_WINDOW_MS`        | `60000` | Fixed window length in milliseconds           |
| `RATE_LIMIT_AUTH_MAX_PER_IP`       | `20`    | Maximum requests per client IP per window     |
| `RATE_LIMIT_AUTH_MAX_PER_IDENTITY` | `5`     | Maximum requests per identity hint per window |

**429 error contract and headers:**

- On throttling the API returns HTTP `429` with the standard error envelope
  `{ error: { code: 'RATE_LIMITED', category: 'client', message, correlationId } }`.
- Responses include `Retry-After` (seconds until window reset) and
  `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` (epoch
  seconds) headers on throttled responses.
- When the request carries `x-correlation-id` it is echoed in the response and
  present in structured throttling logs.

**Fail-closed behavior:**

- If Redis is unavailable, credential-bearing authentication attempts are
  **refused** (never allowed). The guard returns the same `RATE_LIMITED` error
  contract. The refusal is logged in redacted form (subject values are never
  logged or persisted). The limiter never logs or persists submitted credentials.

### Reference endpoints

`ExampleController` is a non-business reference resource that demonstrates the
conventions (validation, success, error, pagination). It is not a domain and is
replaced by the first real module.

| Method | Path                                  | Purpose                                                    |
| ------ | ------------------------------------- | ---------------------------------------------------------- |
| POST   | `/api/v1/examples`                    | Validate a body and create a reference item (`201`)        |
| GET    | `/api/v1/examples`                    | List with the standard pagination envelope                 |
| GET    | `/api/v1/examples/:id`                | Fetch one item, or the standard `404` error                |
| GET    | `/api/v1/examples/probe/server-error` | Development/test only: raises a `500` to show the contract |

## Background jobs (FND-007)

Async work runs outside the HTTP request lifecycle, in the Worker process; the
Scheduler only produces work. Full conventions:
`docs/product/v1/11-engineering/14-background-jobs.md`.

- **Queue.** A `JobQueuePort` implemented with **Redis Streams** and a consumer
  group, so each envelope reaches one Worker at a time and survives a crash.
  Redis stays infrastructure only (TECH-007); a payload is never inspected by the
  queue, so a new job type needs no queue change.
- **Defining a job.** `defineJob<Payload>({ type, execute })` registered in
  `JobsModule`. A duplicate type is rejected at startup; an unregistered type
  reached by the Worker becomes a visible terminal failure, never a crash.
- **Lifecycle.** `queued → running → completed | retrying | failed`. State is
  written before the stream entry is acknowledged, so no outcome is hidden.
- **Retry.** Only `RetryableJobError` is retried, with exponential jittered
  backoff (`WORKER_RETRY_*`) capped by `WORKER_MAX_ATTEMPTS`. A `TerminalJobError`
  or an unexpected error is never retried — an unknown outcome is not safe to
  repeat. An exhausted budget parks the job as `failed` for review.
- **Idempotency.** A definition may declare an `idempotencyKey`; a duplicate
  delivery of a completed job is skipped instead of repeating its effect.
- **Observability.** Every execution emits one structured JSON line with
  `jobId`, `type`, `attempt`, `maxAttempts`, `correlationId`, `status`,
  `durationMs` and the failure category (redacted), ready for a metrics layer.
- **Crash recovery.** Entries whose consumer died before acknowledging are
  reclaimed after a visibility timeout (`JOB_VISIBILITY_TIMEOUT_MS`).

Local run (Redis must be up: `pnpm infra:up`):

```bash
# two terminals
SERVICE_NAME=worker    pnpm --filter @accounting-saas/backend dev:worker
SERVICE_NAME=scheduler pnpm --filter @accounting-saas/backend dev:scheduler

# a third: enqueue a sample job (infrastructure-only, no business logic)
pnpm --filter @accounting-saas/backend build
pnpm --filter @accounting-saas/backend job:enqueue sample.echo '{"message":"hi"}'
pnpm --filter @accounting-saas/backend job:enqueue sample.retry-then-succeed '{"succeedOnAttempt":3}'
pnpm --filter @accounting-saas/backend job:enqueue sample.retry-exhausted
pnpm --filter @accounting-saas/backend job:enqueue sample.terminal-failure
```

Sample job types live in `src/infrastructure/jobs/sample/`: `sample.echo`,
`sample.retry-then-succeed`, `sample.retry-exhausted`, `sample.terminal-failure`,
plus the `sample.periodic-echo` schedule that the Scheduler enqueues. They log,
throw and complete — they perform no business operation.

## Shared kernel primitives (SHR-001)

`src/shared/` holds the framework-independent value objects every module uses for
identifiers, money, quantities and dates. Full contract:
`docs/product/v1/11-engineering/15-shared-kernel-primitives.md`.

```ts
import { RoundingMode } from '../shared/primitives/rounding-mode.js';
import { Currency } from '../shared/money/currency.js';
import { Money } from '../shared/money/money.js';
import { BusinessDate } from '../shared/time/business-date.js';
import { EntityId } from '../shared/id/entity-id.js';

const total = price.multiply(quantity, RoundingMode.HALF_UP); // rounding is mandatory
const vat = total.multiply('0.10', RoundingMode.HALF_UP);
const issuedOn = BusinessDate.parse(payload.issuedOn); // YYYY-MM-DD, no timezone
const id = EntityId.generate();
```

- **No floating point.** `Money` and `Quantity` store an exact decimal on `bigint`;
  `0.1 + 0.2` is `0.3`, never `0.30000000000000004`.
- **Amount and currency stay together.** Mixing currencies or units is rejected, not
  coerced. `Currency.register(...)` adds a currency without touching any domain code;
  the MVP registers `IRR` only.
- **Invalid states are rejected** with `InvalidPrimitiveError`, naming the primitive
  and the field — distinct from `DomainError`, which stays for client-safe business
  failures.
- **Four temporal roles stay distinct**: Business Date and Accounting Date are
  `BusinessDate` (`YYYY-MM-DD`); Created At and Posted At are `DateTime` (UTC
  instant). Name the field for the role.
- **No framework dependency.** `src/shared/framework-independence.spec.ts` walks the
  folder and fails the test run if a file imports anything beyond `node:*` and
  sibling files inside `shared/`.

## Result and error model (SHR-002)

`src/shared/errors/` holds the framework-free model for _expected_ failures. Full
contract: `docs/product/v1/11-engineering/16-result-and-error-model.md`.

```ts
import { Result } from '../shared/errors/result.js';
import { NotFoundError, StateViolationError } from '../shared/errors/category-errors.js';

if (period === undefined) {
  return Result.fail(new NotFoundError('No open period for that date.'));
}
return Result.ok(invoice);
```

- **The boundary, stated in types:** expected domain failure → `Result` /
  `DomainError`; unexpected technical failure → throw, and let the infrastructure
  turn it into `INTERNAL_ERROR`. The domain never maps, logs or serializes.
- **`DomainError`** carries a stable upper-snake `code`, a shared `category`
  (`VALIDATION` | `BUSINESS_RULE` | `CONFLICT` | `NOT_FOUND` | `STATE_VIOLATION`),
  optional structured `details`, and a `toJSON()` snapshot. `cause` is deliberately
  excluded from that snapshot, because a cause is where a technical exception tends
  to hide. Instances are frozen.
- **`Result`** exposes safe `value()` / `error()` reads, `match`, `map`, `mapError`,
  `andThen`, `orElse`, `getOrElse`, and `Result.all(...)` to compose many outcomes
  into one that reports _every_ failure. Its combinators do not catch exceptions.
- **Details are serializable by construction**: `code` + `message` + optional
  `field` plus primitive extras only. Objects, arrays and non-finite numbers are
  rejected, so a stack trace or a query cannot ride along.
- No NestJS, HTTP, ORM, Redis or MySQL import is permitted here —
  `src/shared/framework-independence.spec.ts` fails the run if one appears.

## Command / Query / Event contracts (SHR-003)

`src/shared/messaging/` holds the framework-free contracts modules communicate through.
Full contract: `docs/product/v1/11-engineering/17-command-query-event-contracts.md`.

```ts
import { Command } from '../shared/messaging/command.js';
import { DomainEvent } from '../shared/messaging/domain-event.js';
import { causedBy } from '../shared/messaging/message.js';

class PostAccountingDocument extends Command<PostingPayload> {
  constructor(payload: PostingPayload, options?: MessageOptions) {
    super('PostAccountingDocument', payload, options);
  }
}

class AccountingDocumentPosted extends DomainEvent<PostedData> {
  constructor(data: PostedData, options?: MessageOptions) {
    super('AccountingDocumentPosted', data, options);
  }
}

const event = new AccountingDocumentPosted(data, causedBy(command));
```

- **Three readings, enforced at construction:** `Command` = intent (`PostAccountingDocument`),
  `Query` = read (`GetSupplierBalance`), `DomainEvent` = past-tense fact
  (`AccountingDocumentPosted`). A fact-shaped command name or an intent-shaped event
  name throws `InvalidPrimitiveError` before an instance exists.
- **Shared envelope:** `kind` + stable `name` + `metadata` (`messageId`, `messageType`,
  `timestamp`, `version`, and optional `tenantId`, `correlationId`, `causationId`) plus
  the body — `payload` / `params` / `data`. No HTTP, Redis, ORM or provider type is
  referenced, and nothing business-specific lives in the kernel.
- **Immutable value snapshots:** the message is frozen and its body deep-frozen, so
  pass plain, self-contained data — never a live entity.
- **`causedBy(source)`** links an effect to its cause: causation id, the flow's
  correlation and the tenant are inherited; an explicit option always wins.
- **Tenant context is resolved by the application** from the authenticated principal,
  never taken from a client-supplied field; **event versions** are explicit (`1..9999`,
  default `1`) so consumers can evolve (ADR-005, section 11).
- Buses, outbox, persistence and delivery are deliberately not here — they are
  Infrastructure work, out of scope for the shared kernel.

## Repository and persistence ports (SHR-004)

`src/shared/persistence/` holds the framework-free contracts a module declares its
repository from. Full contract:
`docs/product/v1/11-engineering/18-repository-and-persistence-ports.md`.

```ts
import { LoadsById, UpdatesAggregate } from '../shared/persistence/repository-ports.js';
import { Revision } from '../shared/persistence/revision.js';
import { PersistenceError } from '../shared/persistence/persistence-error.js';

// domain/ — the module's own repository, assembled from the shared capabilities
export interface AccountingDocumentsRepository
  extends LoadsById<EntityId, AccountingDocument>, UpdatesAggregate<AccountingDocument> {}

// application/ — load, change in Domain, write against the revision read
const loaded = await repository.get(id); // absent → undefined, not an error
if (loaded === undefined) return Result.fail(new NotFoundError('No open document.'));
await repository.update(changed, loaded.revision); // stale → PersistenceError(CONFLICT)
```

- **Ownership first.** The repository belongs to the module that owns the data:
  interface in that module's `domain/`, adapter in its
  `infrastructure/persistence/`. Another module imports neither (ADR-003).
- **No generic repository.** The kernel ships capabilities — `get`, `add`,
  `update`, `exists`, `find` — plus `ReadPort`; no `GenericRepository`, no
  criteria builder, no `query()`, no `delete`. A module adds its own methods over
  closed criteria types only.
- **Optimistic concurrency by construction.** Every write names the
  `expectedRevision` it believes is current, so a stale write is a `CONFLICT`
  instead of a silent overwrite (ADR-004, section 27) — which is also what keeps
  historical records from being rewritten.
- **One failure boundary.** Adapters translate driver problems into
  `PersistenceError` (`UNAVAILABLE` retryable, `TIMEOUT`/`UNKNOWN` with an
  unknown outcome that must be verified before any retry); the use case catches
  it at the boundary, maps a conflict through `toDomainError()` into the shared
  `ConflictError`, and lets everything else stay a thrown technical failure.
- **Read ports are separate** (`ReadPort`): read-only, module-owned criteria with
  the company scope the application resolved, plain serializable read models out —
  never an aggregate.
- **Enforced, not promised.** `src/shared/persistence/persistence-conventions.spec.ts`
  and `src/modules/module-boundaries.spec.ts` fail the run on a delete, a generic
  repository, an implementation token, an impure Domain import or a cross-module
  reach into another module's persistence.

## Transaction boundary (SHR-005)

`src/shared/transaction/` holds the framework-free contract that makes several
persistence operations commit or roll back as one unit; the mechanics live in
`src/infrastructure/database/` (`DrizzleTransactionRunner`, `scopedDatabase`).
Full contract: `docs/product/v1/11-engineering/19-transaction-boundary.md`.

```ts
import { Inject } from '@nestjs/common';
import { TRANSACTION_BOUNDARY } from '../infrastructure/database/database.tokens.js';
import type { TransactionBoundary } from '../shared/transaction/transaction-boundary.js';

constructor(
  @Inject(TRANSACTION_BOUNDARY) private readonly transactions: TransactionBoundary,
) {}

async execute(command: PostInvoice): Promise<Result<Invoice, DomainError>> {
  try {
    return await this.transactions.execute(async () => {
      const customer = await this.customers.get(command.customerId); // joins the boundary
      if (customer === undefined) return Result.fail(new NotFoundError('No such customer.'));
      await this.invoices.add(invoice); // same connection, same boundary
      await this.ledger.post(posting);   // commits with it — or rolls back with it
      return Result.ok(invoice);
    });
  } catch (error) {
    if (error instanceof PersistenceError) {
      const domainError = error.toDomainError();
      if (domainError !== undefined) return Result.fail(domainError); // CONFLICT
    }
    throw error;
  }
}
```

- **Application owns the boundary.** One `execute(...)` per unit of work: it
  commits when the work resolves with no failure reported and rolls everything
  back when it throws, when a failed `Result` surfaces, or when a failure inside
  was swallowed (`TransactionBoundaryError`, cause = the original failure).
- **Nesting joins, never forks.** A second `execute` inside an open boundary
  participates in it — no second commit, no savepoint — so an inner operation
  can never commit half a use case.
- **Repositories participate, never open.** Adapters call `scopedDatabase(db)`:
  inside a boundary they get its transaction handle, outside one a plain
  connection. Domain never sees any of this — `module-boundaries.spec.ts`
  fails the run if `domain/` imports `src/shared/transaction/`.
- **Propagation is a `node:async_hooks` store** (`TransactionContext`), visible
  through the async chain of the running `execute` only; no HTTP middleware,
  no Redis, no provider API.
- **Rollback covers database effects only.** An external call made inside the
  boundary (provider API, object storage, notification) keeps its effect and
  needs retry / compensation outside it (ADR-004, sections 9 and 12–13).
- **Concurrency is unchanged.** Writes still name their `expectedRevision`; a
  conflict inside a boundary (`PersistenceError(CONFLICT)` → `ConflictError`)
  rolls the boundary back instead of overwriting the winner's row.
- **Tests.** `src/shared/transaction/*.spec.ts` and
  `src/infrastructure/database/scoped-database.spec.ts` prove the semantics in
  unit runs; `test/transaction-boundary.e2e-spec.ts` (opt-in,
  `MYSQL_INTEGRATION=1`) proves them on a real MySQL server — commit, rollback,
  invisibility until commit, concurrent conflict, and the database/external
  effect line.

## Transactional outbox (SHR-006)

`src/infrastructure/outbox/` records a domain event inside the same transaction
as the state change it reports, then publishes it to the Redis event stream from
a background loop — so no code ever writes the database and Redis at the same
time. Full contract:
`docs/product/v1/11-engineering/20-transactional-outbox.md`.

```ts
import { Inject } from '@nestjs/common';
import { OUTBOX_RECORDER } from '../infrastructure/outbox/outbox.tokens.js';
import type { OutboxRecorder } from '../infrastructure/outbox/outbox-recorder.js';

constructor(@Inject(OUTBOX_RECORDER) private readonly outbox: OutboxRecorder) {}

async execute(command: PostInvoice): Promise<Result<Invoice, DomainError>> {
  return this.transactions.execute(async () => {
    await this.invoices.add(invoice);
    // Same transaction as the write above: commit together, roll back together.
    await this.outbox.record(new InvoicePosted(data, causedBy(command)));
    return Result.ok(invoice);
  });
}
```

- **Recording requires an open boundary.** `record` throws
  `OutboxTransactionRequiredError` with no transaction on the stack — the row
  must ride the use case's connection or the atomicity promise is void.
- **Identity is fixed at record time.** The row stores the envelope once
  (`event_id` = `metadata.messageId`, unique) and every attempt republishes the
  same bytes; consumers deduplicate on that id. Exactly-once is not claimed —
  at-least-once plus idempotent consumers is (ADR-004, section 15).
- **State machine:** `pending → publishing → published`, with `retrying`
  (bounded, jittered backoff) and `failed` (permanent failure or exhausted
  attempts, kept forever and recoverable via `requeue`). The claim is an atomic
  `UPDATE … ORDER BY … LIMIT` under a fresh `claim_id`, so concurrent publishers
  split a batch instead of double-publishing it.
- **The Worker publishes it.** The Scheduler enqueues `outbox.publish` every
  `OUTBOX_PUBLISH_INTERVAL_MS`; the job runs one `publishBatch` and logs the full
  account (`released/claimed/published/retrying/failed`). A crashed run's rows
  are released after a 60s visibility timeout and retried — a duplicate delivery
  with the same `event_id`, never a silent loss.
- **Configuration** (`OUTBOX_BATCH_SIZE`, `OUTBOX_MAX_ATTEMPTS`,
  `OUTBOX_RETRY_BASE_DELAY_MS`, `OUTBOX_RETRY_MAX_DELAY_MS`,
  `OUTBOX_PUBLISH_INTERVAL_MS`) is validated once with every other contract and
  read through `config.outbox`.
- **Tests.** `src/infrastructure/outbox/*.spec.ts` prove the recorder, the state
  machine, the job tick and the Redis adapter against ports;
  `test/outbox.e2e-spec.ts` (opt-in, `MYSQL_INTEGRATION=1`) proves the real
  server behavior — invisible until commit, rollback leaves nothing to publish,
  backoff gating, permanent → failed → requeue, exhausted budget, crashed-run
  recovery, and two concurrent publishers never claiming the same row.

## Tenant context (SHR-007)

`src/shared/tenant/` holds the framework-free abstraction for the company
boundary an operation runs under: a `TenantContext` with three states
(`available`, explicit `system`, `missing`) and the ambient `TenantScope` that
propagates it down the async call chain on `node:async_hooks` — the same
mechanism as the transaction boundary, with no HTTP, NestJS, Redis or database
type underneath. Full contract:
`docs/product/v1/11-engineering/21-tenant-context.md`.

```ts
import { TenantScope } from '../shared/tenant/tenant-scope.js';
import { tenantScopedMessageOptions } from '../shared/tenant/tenant-message-options.js';

// A trusted entry point (today: the Worker / a test; later: the auth guard)
// establishes the scope; everything below reads it without a parameter.
await TenantScope.run(createTenantContext(companyId, { correlationId }), async () => {
  const tenant = TenantScope.require(); // throws TenantContextMissingError when absent
  return new PostInvoice(payload, tenantScopedMessageOptions());
});
```

- **Three states, fail closed.** `TenantScope.current()` is always one of
  `available` (tenant + optional correlation), `system` (explicitly no tenant —
  infrastructure jobs), or `missing`. `require()` and
  `tenantScopedMessageOptions()` throw `TenantContextMissingError` unless the
  scope is available, so a tenant-scoped operation refuses to run rather than
  degrading to a wider one.
- **Never from the client.** No header, body or query is ever read as tenant
  identity (doc 17, §8): the context is established only from a trusted
  boundary — an authenticated principal (later), a job envelope (now), a test.
  The e2e proves a spoofed `x-tenant-id` header stays `missing`.
- **Messages stamp themselves.** `tenantScopedMessageOptions()` fills
  `metadata.tenantId`/`correlationId` from the ambient scope, with an explicit
  value (e.g. `causedBy(command)` inheriting its cause's tenant) always winning.
- **Jobs restore their context.** `JobEnqueuer` defaults `companyId` and
  `correlationId` from the ambient scope; `JobDispatcher` restores
  `envelope.companyId` around the execution (`run` / `runAsSystem`). A job
  declaring `tenantScoped: true` without a `companyId` never runs — it is
  parked as terminal (ADR-008, §12/§14).
- **Domain stays explicit.** `module-boundaries.spec.ts` fails the run if
  `domain/` imports `src/shared/tenant/`: Domain receives the tenant scope as
  an operation input, never through ambient state.
- **Tests.** `src/shared/tenant/*.spec.ts` cover creation, validation,
  propagation, concurrent isolation and nesting;
  `src/infrastructure/jobs/*.spec.ts` cover envelope restore and the
  tenant-scoped refusal; `test/tenant-context.e2e-spec.ts` proves spoofed
  headers, concurrent-request isolation and no cross-request leakage over real
  HTTP.

## Tenant isolation (TNT-004)

Tenant isolation ensures that every tenant-owned operation can access only the records belonging to the active tenant. This boundary must be enforced in authorization, application operations, and persistence—not only in the user interface.

Related documentation:

- [Tenant context](../../docs/product/v1/11-engineering/21-tenant-context.md)
- [Tenant membership validation](../../docs/product/v1/11-engineering/25-tenant-membership-validation.md)
- [Tenant isolation](../../docs/product/v1/11-engineering/26-tenant-isolation.md)
- [Tenant isolation contract tests](../../docs/testing/tenant-isolation.md)

### Tenant resolution and authorization

For HTTP requests, the authorization guard validates the authenticated principal, the requested tenant, and the required permission or membership policy. A tenant ID in a route is a claim to validate, not proof of access. A conflicting `x-tenant-id` header must not select or widen the tenant.

After successful authorization, the global `TenantScopeInterceptor` establishes the tenant scope for the request. The active scope is propagated through the asynchronous call chain using `TenantScope`.

Tenant context has three states:

- `available`: an active tenant has been established.
- `system`: an explicitly declared platform-level operation.
- `missing`: no tenant context has been established.

Tenant-scoped operations must fail closed when the required tenant context is missing. Operations that intentionally cross tenant boundaries must explicitly declare system scope; missing context must never silently become unrestricted access.

### Tenant-safe persistence

Repository adapters that read or write tenant-owned records must enforce the active tenant. Do not trust a tenant ID supplied by the client as the source of ownership.

Use the shared helpers in `src/infrastructure/database/tenant-scoped.ts`:

- `requireTenantId()` requires an available tenant scope.
- `tenantEq(column)` builds a Drizzle equality predicate using the active tenant ID.
- `assertTenantOwnership(tenantId, operation)` verifies that a record belongs to the active tenant before a write.
- `assertTenantCriterion(tenantId, operation)` validates an explicit tenant criterion against the active scope.
- `requireSystemScope(operation)` requires an explicitly declared system operation.
- `assertPlatformWrite(operation)` prevents platform-level writes while running in an available tenant scope.

For example, a tenant-owned query should include the central tenant predicate:

```ts
await db
  .select()
  .from(memberships)
  .where(and(tenantEq(memberships.tenantId), eq(memberships.id, id)));
```

The tenant predicate must be applied to every relevant query path. Checking ownership in the UI or relying only on a route parameter does not provide database isolation.

The root `tenants` registry is a special case: its records do not have a `tenant_id` column and are not filtered using `tenantEq()`. Do not copy this exception to ordinary tenant-owned entities.

### Error behavior

The error response depends on where the failure is detected:

- Authorization failures, including denied tenant access and conflicting tenant claims, are mapped to HTTP `403 Forbidden` by the authorization error mapper.
- A missing tenant context detected by the shared tenant infrastructure maps to `TENANT_REQUIRED` with HTTP `400 Bad Request`.
- A tenant-isolation violation detected by the shared tenant infrastructure maps to `FORBIDDEN` with HTTP `403 Forbidden`.

Authorization responses must not disclose whether another tenant, membership, or record exists.

### Adding a tenant-owned entity

Every new tenant-owned entity must carry its tenant ownership, enforce isolation in its repository operations, and have an isolation test.

When adding an entity:

1. Store its tenant ownership and ensure tenant-owned reads and writes are constrained to the active tenant.
2. Use the shared tenant helpers where applicable instead of trusting client-supplied tenant IDs.
3. Register the entity with `registerTenantIsolationSuite(...)` from `test/support/tenant-isolation-contract.ts`.
4. Supply a fresh two-tenant fixture and an adapter that invokes the real use case or HTTP route.
5. Enable the optional contract hooks for the operations the entity exposes, such as list, search, create, update, delete, and HTTP header tampering.
6. Run the relevant isolation tests and verify that one tenant cannot read or modify another tenant's records.

The reusable contract checks foreign-ID reads, missing tenant scope, and concurrent reads. Depending on the hooks supplied, it also checks list/search isolation, creation with an untrusted tenant ID, foreign-record updates and deletions, and tampered tenant headers.

The adapter must normalize only expected access refusals to `{ allowed: false }`. Unexpected errors must be rethrown so that the test fails rather than hiding a defect.

The example in `test/tenant-isolation-contract.e2e-spec.ts` covers the root `Tenant` registry. Because the root registry has no `tenant_id` column, it uses the record's own ID as its boundary and disables the swapped-identifier check. For an ordinary tenant-owned entity, `tenantIdOf` must return the record's actual tenant ID, and the adapter must reflect that entity's real ownership rules. The working `Role` example in `test/role-tenant-isolation-contract.e2e-spec.ts` demonstrates this pattern using the real role use cases and an in-memory repository.

See [Tenant isolation contract tests](../../docs/testing/tenant-isolation.md) for the adapter requirements and test commands.

### Verification

The following tests cover important parts of the tenant-isolation boundary:

- `src/infrastructure/database/tenant-scoped.spec.ts` tests shared tenant-scope and ownership checks.
- `src/modules/identity/infrastructure/persistence/tenant-filter-contract.spec.ts` verifies that the membership repository query includes the active tenant predicate.
- `test/tenant-isolation-contract.e2e-spec.ts` exercises the reusable two-tenant isolation contract for the root `Tenant` registry.
- `test/role-tenant-isolation-contract.e2e-spec.ts` demonstrates the contract for a tenant-owned entity and tests cross-tenant reads, swapped identifiers, missing scope, concurrent reads, and list isolation.
- `test/tenant-isolation.e2e-spec.ts` exercises the HTTP authorization and tenant-scope boundary.

Run the relevant isolation tests when changing tenant ownership, repository filters, authorization, or tenant-scope behavior. See the [tenant isolation test guide](../../docs/testing/tenant-isolation.md) for the available commands.

## Optimistic concurrency (SHR-008)

`src/shared/persistence/optimistic-concurrency.ts` and `stale-revision.ts` hold
the shared mechanism that keeps a protected record from being silently
overwritten by a rival write. Full contract:
`docs/product/v1/11-engineering/22-optimistic-concurrency.md`.

```ts
import { staleRevisionConflict, toConflict } from '../shared/persistence/optimistic-concurrency.js';

// infrastructure/persistence/ — one statement, so the check and the write are
// the same step: nothing can land between them (ADR-004, section 27).
const [header] = scopedDatabase(db)
  .update(schema)
  .set({ name, revision: expectedRevision.value + 1 })
  .where(and(eq(schema.id, id), eq(schema.revision, expectedRevision.value)));

if (header.affectedRows === 0) {
  throw staleRevisionConflict('AccountingDocuments.update', expectedRevision);
}

// application/ — a lost race is the one storage failure a caller can act on
try {
  await repository.update(changed, loaded.revision);
} catch (error) {
  const conflict = toConflict(error);
  if (conflict !== undefined) {
    return Result.fail(conflict); // ConflictError + STALE_REVISION detail
  }
  throw error; // unreachable store, refused write — technical, stays thrown
}
```

- **A revision is a token, not a business value.** `Revision` is a deterministic
  `1..2147483647` integer that moves by exactly one per _successful_ write and
  carries no period, status or ownership meaning. It is read with the record
  (`Loaded<T>`), required back on write, and Domain never has to store it.
- **A stale write fails and the record does not move.** `update(aggregate,
expectedRevision)` has no path that omits the expectation, so a silent
  last-write-wins write is unrepresentable; the losing write leaves the winner
  untouched and advances nothing.
- **The failure is distinguishable.** A lost race is a `PersistenceError(CONFLICT)`
  (`retryable: false`, `outcomeKnown: true`) whose cause is the plain-data
  `StaleRevision { expected, actual? }`; `isConcurrencyConflict` and
  `staleRevisionOf` read it back, `toConflict` translates it into the shared
  `ConflictError` with an `STALE_REVISION` detail — a category no validation
  failure can claim.
- **Check and mutation share the boundary.** Adapters write through
  `scopedDatabase(...)`, so the compare-and-swap runs on the use case's own
  transaction: a conflict rolls the whole boundary back instead of committing
  half a use case (SHR-005).
- **No hidden retry.** The infrastructure never replays a failed business
  mutation — reloading, rebuilding, asking for review or returning the conflict
  to the caller is the application's or the owning Domain's decision.
- **Tests.** `src/shared/persistence/optimistic-concurrency.spec.ts` and
  `stale-revision.spec.ts` cover load, stale refusal, revision progression,
  several concurrent writers, distinguishability, no-retry and the boundary;
  `test/optimistic-concurrency.e2e-spec.ts` (opt-in, `MYSQL_INTEGRATION=1`)
  proves the same contract on real MySQL transactions racing on one row.

## Database schema and migrations (FND-008)

MySQL is the only database (TECH-002) and Drizzle the only ORM (TECH-003). The
connection lives in `src/infrastructure/database/` (`DatabaseModule`): a lazily
drained `mysql2` pool behind a single shared Drizzle instance
(`DATABASE` token), with the transaction boundary exported alongside it. The
pool is owned by infrastructure and shut down in `onApplicationShutdown`; the
readiness probe pings it for `/api/health/ready`.

**Schema ownership follows the module boundaries.** There is no global schema
file. Each business module owns the tables of its own persistence boundary in
`<module>/infrastructure/persistence/*.schema.ts` (Drizzle `mysqlTable`
definitions, foreign keys only _inside_ the module), and infrastructure-owned
persistence (the outbox) keeps its schema beside its adapter.
`src/modules/README.md` states the boundary rules
(`module-boundaries.spec.ts` enforces them); Drizzle and `mysql2` imports may
appear in `infrastructure/` only, never in `domain/` or `application/`.

**Migrations are versioned SQL in `drizzle/`**, generated from the schema
files by drizzle-kit with a deterministic journal (`meta/_journal.json`) and
applied explicitly — never implicitly at boot:

```bash
pnpm infra:up                            # MySQL in Docker (infrastructure/)
pnpm --filter @accounting-saas/backend build
cp .env.example .env                     # MySQL credentials for the toolchain
pnpm --filter @accounting-saas/backend db:generate   # new migration from schema diff
pnpm --filter @accounting-saas/backend db:check      # fail on migration-history conflicts
pnpm --filter @accounting-saas/backend db:migrate    # apply pending migrations (drizzle-kit migrate)
pnpm --filter @accounting-saas/backend db:migrate:status # applied/pending counts
```

- **Tracked deterministically** in `__drizzle_migrations`: the same journal
  always produces the same applied set, and re-running an applied folder is a
  verified no-op.
- **Applied by `db:migrate`** (`drizzle-kit migrate`), which reads the same
  `drizzle.config.ts` — credentials come from `loadConfiguration()`, no extra
  environment wiring. From a fresh clone, `pnpm run dev:local` runs this step
  automatically once the infrastructure is healthy.
- **Fail-safe**: a migration command fails — with a non-zero exit and no
  continuation — on missing or invalid configuration, an unreachable database,
  an inconsistent journal or a statement that cannot apply. A half-applied
  schema is never reported as ready.
- **No destructive workflow by accident**: schema changes reach a database
  only through a generated, committed, reviewable migration
  (`docs/product/v1/11-engineering/07-database-and-migrations.md` holds the
  compatibility rules for sensitive changes).
- Persistence integration tests are opt-in and reuse the same configuration
  boundary: `pnpm infra:up` then
  `MYSQL_INTEGRATION=1 pnpm --filter @accounting-saas/backend test`
  — the global setup (`test/support/database-global-setup.ts`) applies the
  migration journal once before any spec runs, so the specs exercise the real,
  indexed schema (see `test/database-migrations.e2e-spec.ts`).

## Product Owner bootstrap and development/test seeding (DEV-001)

### The platform `system-admin` role

The Product Owner is the owner of the **whole product**, not a company
administrator. That platform-wide authority is the `system-admin` role, and it
is deliberately _not_ a tenant role:

|            | tenant roles (`Tenant Administrator`, …)   | platform role (`system-admin`)               |
| ---------- | ------------------------------------------ | -------------------------------------------- |
| Scope      | one company, via a membership              | every company, membership or not             |
| Stored     | `roles` + `membership_roles`               | `platform_authorizations` (no tenant column) |
| Grants     | the registered capabilities the role lists | every registered capability                  |
| Created by | a company administrator                    | Product Owner bootstrap only                 |

The consequence is what the acceptance criteria ask for: platform access is
independent of tenant membership, covers companies created _after_ the
bootstrap, and automatically covers a capability the moment it is registered in
`PERMISSION_CATALOG` — no re-seeding required. It is not an authorization
bypass: the acting identity is still authenticated, the operation still resolves
a tenant scope, and the decision and its refusals are still audited. A
tenant-scoped operation of the Product Owner runs under the target company's
scope like anyone else's; only the capability check short-circuits because the
principal holds platform authority. Nothing a client sends (header, body field,
query parameter, tenant id, role name) can grant it, and ordinary tenant role
management never can: `system-admin` is not in any tenant's role table.

### Environment configuration

```dotenv
SYSTEM_ADMIN_ENABLED=true
SYSTEM_ADMIN_EMAIL=owner@example.test
SYSTEM_ADMIN_PASSWORD=
SYSTEM_ADMIN_DISPLAY_NAME=Product Owner
```

- `SYSTEM_ADMIN_ENABLED` is the only switch, and it is **off by default**:
  bootstrap is opt-in in every environment, and production never inherits a
  development credential.
- With it enabled, a valid `SYSTEM_ADMIN_EMAIL` and a non-empty
  `SYSTEM_ADMIN_PASSWORD` are required; a missing or malformed value fails the
  process at startup, and the validation message names the variable without ever
  echoing the value.
- The email is normalized to lower case; `SYSTEM_ADMIN_DISPLAY_NAME` defaults to
  `Product Owner`.
- The same typed contract is available to the API, Worker, Scheduler and CLI
  processes (`configuration.systemAdmin`).

### Startup provisioning

The API provisions the Product Owner while Nest initializes
(`SystemAdminBootstrapRunner`, `OnApplicationBootstrap`), so the identity exists
**before** the server accepts HTTP requests; a failed bootstrap fails startup
instead of leaving a half-provisioned privileged account.

Provisioning reuses the existing Identity use cases — `CreateUserUseCase`, then
`SetUserCredentialUseCase` (the approved `PasswordHasher` abstraction), then the
platform grant — inside one transaction boundary, and records the fact in the
audit trail. It creates **no** tenant, membership or sample data.

It is idempotent, and the rules are deliberately conservative:

- the identity is looked up by its unique email first, so a restart never
  creates a second Product Owner;
- an existing, fully provisioned Product Owner is _verified_ and left untouched —
  in particular **the password is never reset because the environment variable
  changed**. Rotating the secret is an explicit credential-management operation
  (the credential endpoint), never a side effect of a restart;
- an existing account that does not hold `system-admin`, or that has no
  credential, is a conflict: startup fails with an actionable message instead of
  silently promoting or repairing it;
- `platform_authorizations.user_id` is the primary key, so two instances racing
  through a cold start still produce exactly one grant; the loser re-reads and
  reports success rather than inserting again.

### Seeding development/test data

The dataset is populated by one explicit root-level command, never at startup:

```bash
pnpm seed
```

It is allowed only when the resolved `NODE_ENV` is `development` or `test`. The
refusal happens in code, before the application context — and therefore before
any database access — is created; there is deliberately no override flag.

```bash
pnpm --filter @accounting-saas/backend db:migrate   # apply migrations first (creates seed_fixtures)
pnpm seed                                           # create the dataset
pnpm seed                                           # second run: 0 created, everything reused
```

The command:

1. loads `.env` and the typed configuration exactly like the API (so it works
   from any working directory);
2. ensures the configured Product Owner exists, by reusing the **same**
   idempotent bootstrap the API runs — it never creates a second privileged
   account, and `SYSTEM_ADMIN_ENABLED=false` is an actionable error;
3. creates or reuses the documented fixtures below, through the ordinary
   application use cases (validation, tenant isolation, transactions, audit and
   outbox events all apply);
4. prints one line per fixture (`+ created`, `= reused`), then a count summary,
   and exits non-zero on any failure while closing the database pool cleanly.

The summary names fixture keys only — never an email, password, hash or token.

### The dataset

| Fixture          | What is created                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Product Owner    | the identity from `SYSTEM_ADMIN_*`, holding platform `system-admin` (not a member of any seeded company)                                   |
| Companies        | `بازرگانی آریا` and `گروه صنعتی پارس`, each owned by its administrator                                                                     |
| Users            | per company: an administrator and an accountant, on reserved `.test` addresses                                                             |
| Memberships      | one per seeded user, inside its own company                                                                                                |
| Tenant roles     | `Tenant Administrator` (company read/update, user and role administration, audit read) and `Accountant` (`company.read` only), per company |
| Role assignments | administrator → `Tenant Administrator`, accountant → `Accountant`                                                                          |
| Accounting       | the current Jalali year per company, with its twelve generated periods and the first open period active                                    |

Sign in as a seeded user with the fixture password `Seed-user-password-1!`
(development/test only — it is applied when a user is _created_ and never to an
existing identity). The differences are the point: the accountant of `آریا` can
read its own company and nothing else, the administrator of `آریا` has no access
to `پارس`, and the Product Owner can exercise supported operations in both.

### Repeat runs, and what is never touched

- Users are matched by email, roles by name within the tenant, memberships by
  (user, tenant), fiscal years by label, and companies by the key recorded in
  `seed_fixtures` — a small infrastructure-owned table that maps a stable fixture
  key to the identity it created. A second run therefore reports `0 created`.
- A seeded credential is set only when the user is created: re-running never
  resets a password or overwrites developer-managed data.
- The dataset is created by application use cases, so each unit stays atomic; the
  run as a whole is not one transaction. It is _retry-safe_ instead: every
  fixture is looked up before it is created, so re-running after a partial
  failure completes the missing pieces without destructive cleanup.
- The command never truncates, drops or deletes anything. A conflict (for
  example, a seeded email that exists but is inactive) fails visibly instead of
  being worked around.

### Troubleshooting

| Symptom                                                              | Cause and fix                                                                                                                                                                    |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Refusing to seed the "production" environment`                      | `NODE_ENV=production` (or unset in a production image): seeding is development/test only by design.                                                                              |
| `SYSTEM_ADMIN_ENABLED must be true to seed`                          | Set `SYSTEM_ADMIN_ENABLED=true` plus the email/password, or use a `.env` that already does.                                                                                      |
| `Configured Product Owner email conflicts with an existing identity` | The configured email belongs to a user without the platform grant or without a credential. Resolve it through an audited operator workflow; the bootstrap will not self-promote. |
| API fails to start with a bootstrap error                            | The configured Product Owner cannot be provisioned (conflict, unreachable database, refused credential). The message names the failing step and never a secret.                  |
| `Failed query: … seed_fixtures`                                      | Migrations are pending: run `pnpm --filter @accounting-saas/backend db:migrate`.                                                                                                 |

## Rules for new code

See `src/modules/README.md` (module boundaries) and `src/shared/README.md` (shared
kernel). In short: business rules live in `domain/`, use cases in `application/`,
technology in `infrastructure/`, HTTP adapters in `presentation/`, and no module ever
touches another module's internals. Amounts, quantities, identifiers and dates come
from `src/shared/`, never from a hand-rolled type in a module. Expected failures
are returned as `Result`, not thrown; unexpected ones are thrown, not returned.
Modules talk to each other only through the command, query and domain-event
contracts in `src/shared/messaging/` — never through another module's entity,
repository or table. Data access goes through each module's own repository ports
built from `src/shared/persistence/`; no shared connection ever becomes a free
query surface. Operations that must commit together run inside one
`TransactionBoundary.execute(...)` from `src/shared/transaction/`, and
repositories join it through `scopedDatabase(...)` — a repository never opens a
transaction of its own, and Domain code never touches the contract.
