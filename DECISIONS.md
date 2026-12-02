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
- **Database guarantee:** Store the normalized match key and enforce one canonical row per key with a partial unique index. Intake uses an atomic insert-on-conflict path, so simultaneous submissions return the same lead ID rather than creating two canonical rows.
- **Existing data:** Do not delete or rewrite lead IDs or original text. During migration, retain every historical row; mark the oldest row by `created_at` (then `lead_id` for ties) as canonical, and point future duplicate matches to it. Later historical copies remain stored.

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

## Milestone 5 — Deterministic routing

- **Rule precedence:** Reject only explicit validated `SPAM` intent or clear gibberish; the latter requires at least 12 ASCII letters over 3+ words and a vowel ratio `<= 0.15`, or at least 4 words with 75% of 4+ letter tokens containing no vowel. `UNKNOWN` alone is ambiguous and always goes to review. Next send extraction failures, `SUPPORT`, legitimate free-email inquiries, and leads without a syntactically usable email to `NEEDS_REVIEW`.
- **Qualification:** Only `SALES` and `PARTNERSHIP` can be `AUTO_QUALIFIED`, and only at confidence `>= 0.75` with a valid email format plus either verified MX for a non-free email domain or a live company website. Either verification is sufficient; preserve a timeout or negative result from the other branch in the stored enrichment object. Email format is an independent contact requirement; MX checks domain mail configuration only.
- **Fallback reasons:** Below-threshold confidence, non-qualifying intent, or unsuccessful verification remains `NEEDS_REVIEW` with an explicit reason code. A failed extraction is reviewable, not rejected, unless the raw text independently meets the conservative gibberish rule.
- **Persistence and migration:** Save `status`, `routing_reason`, and `routed_at` after the shared pipeline. Existing rows get `routing_state=not_started` and null route fields; rows already in extraction/enrichment pending are marked `pending`. New in-flight leads start `pending`; completed decisions use `complete`. Do not rewrite lead IDs or retroactively route historical records. Duplicates return the stored decision and make no provider or enrichment calls.
- **Trade-off:** The deterministic gibberish test intentionally has a high bar to avoid rejecting short or unusual legitimate messages. In uncertain cases the rules favor `NEEDS_REVIEW`. Fixed routing fixtures are gated behind `NODE_ENV=test` and `CSX_ROUTING_TEST_MODE=fixed` so confidence and evidence paths are repeatable without external services.

## Milestone 6 — Review and audit

- **Review transitions:** Only current `NEEDS_REVIEW` rows can transition to `APPROVED` or `REJECTED`. A transaction uses `BEGIN IMMEDIATE` plus a conditional update on status, review version, and absence of a prior decision; the audit insert shares the transaction. Invalid edits occur before any write; stale or repeated decisions return `409`.
- **Preserve evidence:** Keep the original extraction, original route status/reason, raw message, and enrichment immutable. Store reviewer-edited extraction separately and record before/after field changes, decision, note, and timestamp in an append-only audit event. If email or company domain changes, mark effective enrichment stale while retaining the old enrichment as historical evidence; never use it to qualify the edited contact.
- **History and export:** Historical rows stay `Not routed` with null status and `routing_state=not_started`; pre-upgrade in-flight rows remain `pending`. Filters use the persisted current status, with All including unrouted rows. Export calls the same filter query and quotes every cell, doubling embedded quotes and prefixing formula-leading values with an apostrophe.

## Milestone 7 — Outbound webhook delivery

- **Transaction boundary:** The first `AUTO_QUALIFIED` route and its stable outbound event/payload are committed together. Approval status, review audit event, and outbound event are committed together. Network I/O starts only after commit; rejection, duplicates, repeated reviews, and historical rows never create another initial event.
- **Destination safety and secrecy:** Store one server-side HTTPS URL, but never return or log it. Revalidate it at send time, resolve all A/AAAA results, reject any non-public address, pin the connection to a verified public address, verify TLS, bound the request timeout, and do not follow redirects. The only HTTP loopback exception exists under explicit test-only flags for a controlled local receiver.
- **Attempt outcomes:** Persist each attempt separately from lead status. 2xx means `delivered`; non-2xx and pre-response network errors are `failed`; a timeout is `unknown` because a receiver may have accepted the POST; no configured URL is `skipped`. Restart converts in-progress attempts to `unknown` and unstarted queued events to `skipped` so recovery never claims success without a response.
- **Retry semantics:** Manual retry is rejected while an attempt is in progress or after delivery, and uses the exact saved payload and event ID. Receiver-side deduplication by event ID is required because retrying an unknown timeout can create duplicate effects. Delivery failure does not modify routing or review status.

## Milestone 8 — Observable CSV batches

- **Acceptance and limits:** Validate the UTF-8 CSV body size (2 MiB), header, and 500-row maximum before inserting a batch. Persist the batch plus parsed row records in one transaction, then return `202` and a stable batch ID. The status endpoint exposes durable counts and per-row states without returning raw message contents. Malformed quoting produces a visible invalid parser row; complete records parsed before the ambiguity point remain processable.
- **Concurrency and provider pacing:** Run at most two batch workers concurrently, sequentially within each batch. Every row uses the shared intake pipeline; Gemini requests from CSV, form, and inbound API calls share one process-wide FIFO queue and the existing 4-second default interval. A single retry remains inside that queue and honors `Retry-After` up to 30 seconds.
- **Failure and restart:** CSV validation failures are `invalid`; unexpected row failures are `failed`; saved leads remain `saved` or `duplicate` even when extraction/enrichment has its own failure state. Completed row results are durable. On restart, rows previously `processing` are marked interrupted. A fully completed canonical lead is reconciled to its ID; a lead whose pipeline is still incomplete remains visibly interrupted (with its lead ID if saved), because duplicate intake intentionally does not rerun provider work. Other queued rows resume. This preserves deduplication and the existing transactional outbound event guarantee.
- **Browser visibility:** The dashboard polls the batch status endpoint, renders `completed_rows / total_rows` plus each CSV line and lead ID, and stores the current batch ID in local storage so polling resumes after refresh.

## Milestone 9 — Render and Neon deployment preparation

- **Backend selection:** `DATABASE_URL` selects PostgreSQL; when unset, local development continues to use the existing SQLite file. A present but empty, malformed, or unreachable URL is a startup error and never falls back to SQLite. The public demo must use a fresh Neon database so this migration cannot alter the local SQLite records.
- **PostgreSQL compatibility:** The existing synchronous SQLite database interface is preserved through a `pg` worker-thread bridge, so the intake, deduplication, review/audit, delivery, and CSV transactions stay in their existing shared functions. PostgreSQL replaces `BEGIN IMMEDIATE` with `BEGIN`; unique indexes and conditional writes remain the cross-request concurrency guarantees. Keep one Render service instance because the Gemini queue and batch scheduling are in process.
- **Migrations:** Idempotent `CREATE TABLE IF NOT EXISTS` and additive `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` initialize the relational schema. A PostgreSQL advisory transaction lock serializes startup migration, while `schema_migrations` records the one-time canonical dedupe-key backfill. Existing leads remain intact; oldest `created_at`, then `lead_id`, chooses the canonical row.
- **Deployment:** Pin Node `24.22.1`, use Render `npm ci` / `npm start`, bind `0.0.0.0` on `PORT`, and keep `DATABASE_URL` plus provider credentials in the host's secret environment settings. The service must run outside test mode so provider simulators and loopback webhook support remain disabled.
- **Trade-off:** The worker bridge serializes database access, matching the existing synchronous SQLite request path and limiting concurrency to a single service process. It preserves transaction boundaries without a broad async rewrite; a higher scale deployment should move database operations to async pooling and coordinate queues outside the process.
