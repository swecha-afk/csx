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
