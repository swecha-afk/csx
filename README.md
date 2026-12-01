# ChiSquareX lead intake

Milestones 1–4 provide raw lead intake, durable persistence, cross-channel deduplication, structured LLM extraction, and live email-domain and website enrichment through a public API, a single-lead form, and sequential CSV upload. Routing, review actions, outbound delivery, and deployment are later milestones.

## Requirements

- Node.js 24 or newer (uses the built-in `node:sqlite` module)
- No third-party packages

## Run locally

```powershell
node server.js
```

Open http://localhost:3000. The SQLite database is created at `data/leads.sqlite` by default. Set `CSX_DB_PATH` to use another path. Set `PORT` to change the listening port.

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

## Public ingest API

```powershell
curl.exe -i -X POST http://localhost:3000/api/ingest -H "Content-Type: application/json" -d '{"source":"email","raw_text":"Hi, I would like to discuss a partnership."}'
```

New messages return `201 Created` with `lead_id`, `source`, `duplicate: false`, `created_at`, `extraction_state`, `extracted`, and `extraction_error`. A duplicate returns `200 OK` with the existing `lead_id`, `duplicate: true`, and the stored extraction state/result. Allowed sources: `email`, `form`, `dm`, `transcript`. The endpoint has no login or session requirement. Optional `external_id` is stored on new records and does not affect duplicate matching.

Extraction returns nullable `contact_name`, `email`, `company_name`, `company_domain`, and `budget`; enum `intent` and `urgency`; a `summary`; and a confidence score from 0 to 1. The backend strictly validates the response, grounds nullable contact details, domains, and budgets in the submitted text, and computes `missing_fields`. `extraction_error` includes a safe error code, message, and timestamp when extraction fails. Routing status is not produced in this milestone.

Deduplication matches `raw_text` after normalizing CRLF/CR line endings to LF and trimming surrounding whitespace. It is cross-channel and ignores `source` and `external_id`; the original submitted text is retained. SQLite enforces a unique canonical normalized-text key. Existing duplicate rows are preserved, and the oldest row by `created_at` (then SQLite row order for ties) is used for future matches.

## CSV

Upload a UTF-8 `.csv` file with `source,raw_text` headers and optional `external_id`. Quoted commas and newlines are supported. Limits: 2 MiB and 500 data rows. Rows are saved sequentially. Results identify saved, duplicate, and invalid rows; validation errors remain isolated per row. If malformed quoting makes later boundaries ambiguous, complete earlier records are processed and later content is reported as unrecoverable.

## Verification commands

With the server running and `GEMINI_API_KEY` set, use a unique message so it creates a new lead:

```powershell
curl.exe -s -X POST http://localhost:3000/api/ingest -H "Content-Type: application/json" --data-raw '{"source":"email","raw_text":"Hello, I am Maya at Acme Logistics. Email maya@acme.example. We have an $8k budget for a sales workflow."}'
```

Try another unique message without an email or budget and confirm those values are `null` and both names appear in `extracted.missing_fields`. Repeat either exact message to confirm a `200` duplicate includes the same ID and extraction state. The CSV page shows each row's save/duplicate result and extraction outcome.

The test-only simulators are available only when starting the server with `NODE_ENV=test`. `CSX_LLM_TEST_MODE` accepts `success`, `malformed`, `timeout`, `rate-limit`, `slow`, or `selective-malformed`; `CSX_ENRICHMENT_TEST_MODE` accepts `timeout-mx` or `timeout-website`. Do not use these settings in a production process. For example:

```powershell
$env:NODE_ENV = "test"
$env:CSX_LLM_TEST_MODE = "malformed"
$env:GEMINI_TIMEOUT_MS = "500"
node server.js
```
