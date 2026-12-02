# ChiSquareX lead intake

Milestones 1–6 provide raw lead intake, durable persistence, cross-channel deduplication, structured LLM extraction, live email-domain and website enrichment, deterministic routing, and a human review dashboard through a public API, a single-lead form, and sequential CSV upload. Outbound delivery and deployment are later milestones.

## Requirements

- Node.js 24 or newer (uses the built-in `node:sqlite` module)
- No third-party packages

## Run locally

```powershell
node server.js
```

Open http://localhost:3000. The SQLite database is created at `data/leads.sqlite` by default. Set `CSX_DB_PATH` to use another path. Set `PORT` to change the listening port.

## Review dashboard

The no-login dashboard lists leads under All, Auto-Qualified, Needs Review, Approved, and Rejected. All includes older rows as **Not routed** when they have no routing result. Open any row to inspect its raw text, source, extraction and errors, enrichment checks, routing evidence, timestamps, and audit history. Historical rows with no route migrate as `routing_state=not_started`; a row already processing during upgrade is `pending`. No historical lead is routed automatically.

Only `NEEDS_REVIEW` leads can be approved or rejected. Review edits are validated on the server, `missing_fields` is recomputed, and the original raw message and extraction stay unchanged. The current reviewed extraction is kept separately. If the email or company domain changes, the effective enrichment is marked stale; original checks remain visible under Original enrichment and are not evidence for the edited values. A review decision, field changes, note, and timestamp are committed with one conditional status update and one audit event. A repeated or stale decision returns HTTP `409 REVIEW_CONFLICT`.

Export to CSV downloads only the active status filter. Fields are quoted and escaped for commas, quotes, and line breaks; values beginning with spreadsheet formula prefixes are prefixed with an apostrophe.

## Gemini extraction setup

New leads are saved to SQLite before extraction starts. The app uses Google's Gemini Developer API with `gemini-3.1-flash-lite` by default. Set the key in the backend PowerShell session; never put it in browser code or send it in an intake request:

```powershell
$env:GEMINI_API_KEY = "<your Google AI Studio API key>"
node server.js
```

Optional server settings are `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS` (default 15000, maximum 60000), and `GEMINI_MIN_INTERVAL_MS` (default 4000, maximum 60000). The provider queue paces calls across the form, CSV, and API. A new lead is returned with `extraction_state` set to `complete` or `failed`; a provider failure does not undo the saved raw lead. A duplicate returns the same lead ID and its current stored extraction state without another provider call. Historical rows migrate as `not_started` and are not sent to Gemini automatically.

## Email and website enrichment

After successful extraction, the backend queries MX records for the extracted email domain and makes one HTTPS GET to the company website. It prefers `company_domain`; if absent, it uses the email domain only when that domain is not a known free-email provider. It never derives a domain from the company name. Website requests have no redirects, use a verified TLS connection pinned to a previously checked public IP, time out after 6 seconds by default, and read at most 512 KiB. The timeout and cap are configurable with `DNS_TIMEOUT_MS`, `WEBSITE_TIMEOUT_MS`, and `WEBSITE_MAX_BYTES`.

The response includes `domain_valid`, `is_free_email`, `website_live`, `website_status_code`, `website_title`, `enrichment_errors`, `enrichment_skipped`, `enrichment_state`, and `enrichment_updated_at`. `domain_valid` is `false` when there is no usable MX record and `null` when no email domain was available or the lookup failed. A usable MX record confirms the domain's mail configuration only; it does not verify an individual mailbox. Website results are independent: skipped checks appear in `enrichment_skipped`, while network failures appear in `enrichment_errors`. A negative MX result is marked with `kind: negative_result`; DNS and HTTPS failures use `kind: network`. Enrichment failures preserve the lead and extraction. Existing records migrate as `not_started` and are not automatically looked up.

## Deterministic routing

Each new lead receives a persisted `status`, `routing_reason`, and `routed_at` after extraction and enrichment. Rule precedence is:

1. `REJECTED` for extraction intent `SPAM` or clearly gibberish text. The conservative gibberish check requires at least 12 ASCII letters in 3 or more words and a vowel ratio at or below 0.15, or at least 4 words with 75% of words of 4+ letters containing no vowel. It does not reject an `UNKNOWN` intent by itself.
2. `NEEDS_REVIEW` for extraction failure, `UNKNOWN`, `SUPPORT`, valid free-email inquiries, or no syntactically usable email address. A usable email is format-only; MX is evaluated independently.
3. `AUTO_QUALIFIED` for `SALES` or `PARTNERSHIP` at confidence `>= 0.75`, with a usable email, when either non-free email-domain MX is verified or the company website is live. Either branch is sufficient; the other branch's result/error remains in `enrichment`.
4. All remaining leads are `NEEDS_REVIEW` with a specific reason.

`routing_state` is `pending` while a new lead is being processed, `complete` after a decision, and `not_started` for historical rows. Existing IDs and records are preserved; schema migration adds nullable routing fields without retroactively routing old leads. If a process stops mid-request, the row remains `pending` and a duplicate returns that stored state without rerunning providers.

## Public ingest API

```powershell
curl.exe -i -X POST http://localhost:3000/api/ingest -H "Content-Type: application/json" -d '{"source":"email","raw_text":"Hi, I would like to discuss a partnership."}'
```

New messages return `201 Created` with `lead_id`, `source`, `duplicate: false`, `created_at`, `extraction_state`, `extracted`, `extraction_error`, nested `enrichment`, `status`, `routing_reason`, `routed_at`, and `routing_state`. A duplicate returns `200 OK` with the same lead ID and stored extraction, enrichment, and routing result. Allowed sources: `email`, `form`, `dm`, `transcript`. The endpoint has no login or session requirement. Optional `external_id` is stored on new records and does not affect duplicate matching.

Extraction returns nullable `contact_name`, `email`, `company_name`, `company_domain`, and `budget`; enum `intent` and `urgency`; a `summary`; and a confidence score from 0 to 1. The backend strictly validates the response, grounds nullable contact details, domains, and budgets in the submitted text, and computes `missing_fields`. `extraction_error` includes a safe error code, message, and timestamp when extraction fails.

The review API is `POST /api/leads/{lead_id}/review` with `decision` (`APPROVED` or `REJECTED`), the current `review_version`, and the full editable `extracted` object. Include an optional `review_note`. The response is `200`; invalid fields return `400`, and a stale/completed review returns `409 REVIEW_CONFLICT`. `GET /api/leads/{lead_id}` includes the original and current extraction, original/current enrichment, routing evidence, timestamps, and audit events. `GET /api/leads?filter=...` supports the dashboard filters; `GET /api/leads/export.csv?filter=...` uses the same filter values.

Deduplication matches `raw_text` after normalizing CRLF/CR line endings to LF and trimming surrounding whitespace. It is cross-channel and ignores `source` and `external_id`; the original submitted text is retained. SQLite enforces a unique canonical normalized-text key. Existing duplicate rows are preserved, and the oldest row by `created_at` (then SQLite row order for ties) is used for future matches.

## CSV

Upload a UTF-8 `.csv` file with `source,raw_text` headers and optional `external_id`. Quoted commas and newlines are supported. Limits: 2 MiB and 500 data rows. Rows are saved sequentially. Results identify saved, duplicate, and invalid rows; validation errors remain isolated per row. If malformed quoting makes later boundaries ambiguous, complete earlier records are processed and later content is reported as unrecoverable.

## Verification commands

With the server running and `GEMINI_API_KEY` set, use a unique message so it creates a new lead:

```powershell
curl.exe -s -X POST http://localhost:3000/api/ingest -H "Content-Type: application/json" --data-raw '{"source":"email","raw_text":"Hello, I am Maya at Acme Logistics. Email maya@acme.example. We have an $8k budget for a sales workflow."}'
```

Try another unique message without an email or budget and confirm those values are `null` and both names appear in `extracted.missing_fields`. Repeat either exact message to confirm a `200` duplicate includes the same ID and extraction state. The CSV page shows each row's save/duplicate result and extraction outcome.

The test-only simulators are available only when starting the server with `NODE_ENV=test`. `CSX_LLM_TEST_MODE` accepts `success`, `malformed`, `timeout`, `rate-limit`, `slow`, or `selective-malformed`; `CSX_ENRICHMENT_TEST_MODE` accepts `timeout-mx` or `timeout-website`; and `CSX_ROUTING_TEST_MODE=fixed` supplies deterministic enrichment outcomes for routing threshold checks. Do not use these settings in a production process. For example:

```powershell
$env:NODE_ENV = "test"
$env:CSX_LLM_TEST_MODE = "malformed"
$env:GEMINI_TIMEOUT_MS = "500"
node server.js
```

For repeatable routing checks, start a separate test server with `$env:NODE_ENV="test"`, `$env:CSX_LLM_TEST_MODE="success"`, and `$env:CSX_ROUTING_TEST_MODE="fixed"`. Use unique raw text containing `M5_CONFIDENCE_074` or `M5_CONFIDENCE_075`, `M5_MX_WEBSITE_TIMEOUT`, `M5_WEBSITE_ONLY`, `M5_GMAIL_LIVE_SITE`, `M5_NO_EMAIL_LIVE_SITE`, `M5_BOTH_FAILED`, `M5_SUPPORT`, `M5_SPAM`, or `M5_UNKNOWN`, plus the example email/domain values. The gibberish fixture is `asdf qwer zxcv hjkl`. These fixed fixtures test the shared API pipeline without calling external providers.
