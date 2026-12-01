# ChiSquareX lead intake

Milestones 1–2 provide raw lead intake, durable persistence, and cross-channel deduplication through a public API, a single-lead form, and sequential CSV upload. Extraction, enrichment, routing, review actions, outbound delivery, and deployment are later milestones.

## Requirements

- Node.js 24 or newer (uses the built-in `node:sqlite` module)
- No third-party packages

## Run locally

```powershell
node server.js
```

Open http://localhost:3000. The SQLite database is created at `data/leads.sqlite` by default. Set `CSX_DB_PATH` to use another path. Set `PORT` to change the listening port.

## Public ingest API

```powershell
curl.exe -i -X POST http://localhost:3000/api/ingest -H "Content-Type: application/json" -d '{"source":"email","raw_text":"Hi, I would like to discuss a partnership."}'
```

New messages return `201 Created` with `lead_id`, `source`, `duplicate: false`, and `created_at`. A duplicate returns `200 OK` with the existing `lead_id` and `duplicate: true`. Allowed sources: `email`, `form`, `dm`, `transcript`. The endpoint has no login or session requirement. Optional `external_id` is stored on new records and does not affect duplicate matching.

Deduplication matches `raw_text` after normalizing CRLF/CR line endings to LF and trimming surrounding whitespace. It is cross-channel and ignores `source` and `external_id`; the original submitted text is retained. SQLite enforces a unique canonical normalized-text key. Existing duplicate rows are preserved, and the oldest row by `created_at` (then SQLite row order for ties) is used for future matches.

## CSV

Upload a UTF-8 `.csv` file with `source,raw_text` headers and optional `external_id`. Quoted commas and newlines are supported. Limits: 2 MiB and 500 data rows. Rows are saved sequentially. Results identify saved, duplicate, and invalid rows; validation errors remain isolated per row. If malformed quoting makes later boundaries ambiguous, complete earlier records are processed and later content is reported as unrecoverable.
