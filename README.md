# ChiSquareX lead intake

Milestone 1 provides raw lead intake and durable persistence through a public API, a single-lead form, and sequential CSV upload. Extraction, enrichment, routing, deduplication, review actions, outbound delivery, and deployment are later milestones.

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

Successful requests return `201 Created` with `lead_id`, `source`, and `created_at`. Allowed sources: `email`, `form`, `dm`, `transcript`. The endpoint has no login or session requirement. Optional `external_id` is stored as supplied; deduplication is not implemented in this milestone.

## CSV

Upload a UTF-8 `.csv` file with `source,raw_text` headers and optional `external_id`. Quoted commas and newlines are supported. Limits: 2 MiB and 500 data rows. Rows are saved sequentially. Validation errors are returned per row; if malformed quoting makes later boundaries ambiguous, complete earlier records are processed and later content is reported as unrecoverable.
