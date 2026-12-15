# S6 — Supplier Excel import

Status: approved by the user and implemented; dependency review is recorded in the testing notes.

## Objective and scope

Implement a synchronous supplier import use case and authenticated upload endpoint.
Create valid rows independently, return a result for every nonblank data row, and
never update suppliers. No frontend, background jobs, items, accounts, or balances.
This implementation follows the S6 acceptance criteria supplied in the issue.

## Import contract

- `POST /tenants/:tenantId/suppliers/import`, multipart field `file`.
- Use the existing authentication, tenant authorization, and `supplier.manage`
  permission conventions. Derive tenant and actor exclusively from trusted scope.
- Accept `.xlsx` only, with the XLSX MIME type and verified workbook content.
  Reject legacy `.xls`, CSV, macros, corrupt/encrypted workbooks, and formulas.
- Maximum compressed upload: 2 MiB. Reject size and declared type before parsing.
  Bound decompressed workbook data as well, to prevent ZIP expansion attacks.
- Exactly one worksheet, with at most 1,000 data rows in worksheet rows 2–1,001. Validate workbook structure,
  headers, and row count before creating any supplier. Reject empty workbooks and
  header-only workbooks with a structured file validation error.
- Row 1 contains these exact headers in this order:
  `code`, `name`, `identificationNumber`, `phone`, `email`, `address`, `postalCode`.
  Reject extra, missing, duplicated, or reordered headers, including `tenantId`.
- All populated cells must be text. This preserves leading zeroes in codes,
  identification numbers, phone numbers, and postal codes. Blank optional cells
  mean absent values. Skip fully blank rows; retain original worksheet row numbers.
- Reuse manual-creation DTO validation and domain rules; do not invent stricter
  email/phone formats or bypass field lengths. Map contact columns to `contactInfo`.
- Each valid row runs through supplier creation in its own transaction, including
  its existing success audit. Expected row failures do not roll back other rows.
  No transaction surrounds the import. Every row creation and its audit commit
  atomically; a failed row cannot roll back any successful row.
  Unexpected row infrastructure failures are sanitized row-level errors and later
  rows are still attempted. Connection loss during commit can leave an unknown
  outcome; instruct callers to check existing suppliers before retrying that row.
- Validate a row before duplicate detection. Among valid rows, the first occurrence
  reserves its code, identification number, and normalized name; later matches
  report `duplicate_in_file` with the earlier worksheet row number. Invalid rows
  do not reserve values. Code comparison and name normalization follow the domain.
- Existing code/identification conflicts report `duplicate_existing`. Existing
  normalized-name matches also report `duplicate_existing`, with a reason that
  manual confirmation is required. Imports never set `confirmDuplicate`.
- Preserve result order. HTTP 200 includes summary counts and row results with
  `rowNumber`, `status`, and either `supplierId` or structured reasons containing
  `code`, `message`, and optional `field`/`duplicateOfRowNumber`.
- The four statuses are `created`, `invalid`, `duplicate_in_file`, and
  `duplicate_existing`. Do not return suppliers belonging to another tenant.
- Whole-file errors use the existing API error envelope. Oversized uploads return
  HTTP 413; unsupported file types return HTTP 415; malformed/layout/row-limit
  errors use HTTP 422 for file validation.
- No uploaded file is persisted. Parsing consumes a bounded in-memory buffer.
  Include a usable `.xlsx` sample and API instructions under `docs/`.

## Stack and structure

NestJS 12, TypeScript, existing Result/DomainError contracts, Vitest and Supertest.
The current implementation uses Drizzle/MySQL; this change needs no schema change.
Approved dependency: ExcelJS 4.4.0, declared in the backend and root catalog/lockfile.
Its SAX dependency saxes 5.0.1 is also declared directly for bounded XML preflight.
Dependency review and deferred unreachable advisory paths are recorded in
`docs/testing/supplier-s6-import.md`. Archive expansion is capped at 16 MiB before
ExcelJS parsing; also bound ZIP entries, XML nodes/depth, and worksheet addresses.

- Application: import command/report, framework-independent parser port, import use case.
- Infrastructure: bounded XLSX parser adapter and module wiring.
- Presentation: multipart upload limits, reusable manual DTO row validation,
  documented report DTOs and endpoint.
- Tests: colocated unit specs plus S6 cases in `test/supplier-api.e2e-spec.ts`, reusing
  `test/support/` doubles and existing supplier/database integration patterns.

Use existing `.js` import suffixes, readonly contracts, and Result failures:

```typescript
export interface SupplierImportRowResult {
  readonly rowNumber: number;
  readonly status: 'created' | 'invalid' | 'duplicate_in_file' | 'duplicate_existing';
}
```

## Implementation sequence

1. Define import contracts and shared manual/import validation. Unit-test row
   validation, normalization, duplicate precedence, and original row numbers.
2. Implement bounded parsing and upload rejection. Test wrong extensions/MIME,
   spoofed content, excessive expansion/rows, formulas, headers, and empty files.
3. Implement per-row orchestration using existing creation and transactional audits;
   wire endpoint authorization and Swagger request/response definitions.
4. Add sample workbook and docs. Verify full and mixed imports, existing and file
   duplicates, audit counts, authorization, tenant isolation, and no updates.

## Verification commands

Run from the workspace root:

```sh
pnpm --filter @accounting-saas/backend exec vitest run src/modules/supplier test/supplier-api.e2e-spec.ts
pnpm --filter @accounting-saas/backend typecheck
pnpm lint
pnpm verify
```

Use the repository's database-backed integration setup for persistence/audit
verification. Report unavailable infrastructure or skipped cases explicitly.

## Boundaries and approved decisions

- Always preserve layer independence, tenant scope, manual creation semantics,
  per-created-row auditing, and documented row numbers.
- Never commit, merge, change database migrations, or install an unapproved package.
- The user approved per-row behavior, name-duplicate handling, first occurrence
  rules, the seven-column layout, and server-enforced 2 MiB / 1,000-row limits.
- Hard duplicates are row errors with actionable codes; name duplicates are
  skipped with an explicit confirmation-required code. Every report includes
  counts and original row numbers. Validate the complete structure before writes.
- The user authorized ExcelJS after following the repository dependency process:
  review package ownership, source/scripts, transitives and advisories; add its
  version to the root catalog and reference it only from the backend; regenerate
  the single root lockfile with scripts disabled and retain existing build policy.
