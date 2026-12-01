# Engineering Decisions

## Milestone 1 — Intake and persistence

- **Shared intake logic.** The single-lead form submits to
  `POST /api/ingest`. The inbound webhook uses the same endpoint directly.
  CSV rows reuse the same backend validation and persistence logic, so
  all three channels apply consistent rules.
- **SQLite.** We chose file-backed SQLite for the first milestone because
  it keeps local setup simple and preserves records across server
  restarts. We verified this by looking up an existing lead from each
  intake channel after restarting the server.
- **CSV error handling.** Invalid rows get their own error result, and
  later valid rows can still be saved. An unterminated quote can make
  later row boundaries ambiguous. In that case, the upload reports which
  content it could recover and where processing stopped.
- **Inbound API.** Valid requests return `201` with a lead ID after the
  write succeeds. Blank, missing, or non-string `raw_text` returns a
  JSON `400`. We verified direct access without cookies on localhost.
  Public reachability will be checked after deployment.
## Milestone 2 — Cross-channel deduplication

- **Match rule:** Treat messages as identical when `raw_text`, after CRLF/CR-to-LF line-ending normalization and trimming surrounding whitespace, is identical. Match across all intake channels; `source` and `external_id` do not participate. Preserve the first submission’s original text and metadata.
- **Database guarantee:** Store the normalized match key and enforce one canonical row per key with a SQLite partial unique index. Intake uses an atomic insert-on-conflict path, so simultaneous submissions return the same lead ID rather than creating two canonical rows.
- **Existing data:** Do not delete or rewrite lead IDs or original text. During migration, retain every historical row; mark the oldest row by `created_at` (SQLite row order breaks timestamp ties) as canonical, and point future duplicate matches to it. Later historical copies remain stored.

## Milestone 3 — Structured extraction

- **Provider and validation:** Use Gemini Developer API with a server-side `GEMINI_API_KEY` and structured JSON output. Require the exact documented fields, allowed intent/urgency values, finite 0–1 confidence, and bounded strings. Ground nullable names, email, company domain, and budget in the submitted message; compute `missing_fields` in backend code. Do not accept routing status from the model.
- **Call order and pacing:** Insert the raw lead as `pending` before extraction. Only the insert winner calls the provider; duplicate requests read the existing extraction state, including `pending`, and do not invoke Gemini. Serialize calls in one process with a configurable minimum interval so form, CSV, and webhook requests share pacing.
- **Timeouts and retries:** Bound each request with `GEMINI_TIMEOUT_MS`. Retry malformed or schema-invalid output at most once; retry transient timeout, rate-limit, and provider availability errors at most once. Do not retry permanent configuration or request rejection failures.
- **Failure recovery:** Preserve the raw row if extraction fails; store `failed`, a safe error code/message, and a timestamp. Return the saved lead ID with that state so callers can distinguish persistence from extraction. Existing rows migrate as `not_started`; migration never triggers historical provider calls.

## Milestone 4 — Email and website enrichment

- **Domain selection:** MX checks use the extracted email domain. Website checks prefer the extracted `company_domain`; only when it is absent may a non-free email domain be used. Never infer a domain from a company name. Known free-mail providers (including Gmail and Outlook/Hotmail) set `is_free_email` and are not used as fallback company websites.
- **Meaning of results:** `domain_valid` means the email domain has a usable MX record; it does not assert that the individual mailbox exists. `false` means no usable MX record, while `null` plus a timestamped error means the DNS lookup failed or timed out. Website status/title/live results are independent of MX. Missing inputs are recorded in `enrichment_skipped`; network problems and negative MX results are reported separately in `enrichment_errors`.
- **Safe website request:** Resolve A and AAAA records, reject any non-public destination, then pin the HTTPS connection to one of the validated addresses while retaining hostname-based TLS verification. Do not follow redirects; record the received 3xx status. Bound DNS and HTTPS time and cap response bytes before parsing a title.
- **Failure and persistence:** Save extraction before starting enrichment. Persist both checks' outcomes even if one fails, and never roll back the raw lead or extraction because of an enrichment problem. Duplicate submissions return stored enrichment and do not repeat lookups. Existing rows migrate with `not_started` and are not enriched in the background.
