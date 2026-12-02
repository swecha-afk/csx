# Messy Lead Intake & Triage Pipeline

A web app that turns unstructured business inquiries into reviewable leads. It accepts messages from a form, CSV upload, or public API, extracts structured fields with Gemini, verifies email domains and company websites, and routes each lead using backend rules.

## Live demo

- **Dashboard:** [csx-lead-triage.onrender.com](https://csx-lead-triage.onrender.com)
- **Inbound webhook:** `POST https://csx-lead-triage.onrender.com/api/ingest`

The dashboard and API are open without login. Use synthetic data when testing the public demo. The free hosting instance may take a moment to wake after inactivity.

## Submit a lead with curl

### Bash

```bash
curl -i 'https://csx-lead-triage.onrender.com/api/ingest' \
  -H 'Content-Type: application/json' \
  --data-raw '{"source":"email","raw_text":"Hi, I am Dana from Alder Park Studio. Can we book a demo for invoice approval automation next month?"}'
```

### Windows PowerShell

```powershell
$lead = @{
  source = 'email'
  raw_text = "Hi, I'm Dana from Alder Park Studio. Can we book a demo for invoice approval automation? Test reference $([guid]::NewGuid())."
} | ConvertTo-Json -Compress

$lead | curl.exe -i 'https://csx-lead-triage.onrender.com/api/ingest' `
  -H 'Content-Type: application/json' --data-binary '@-'
```

| Result | Meaning |
|---|---|
| `201 Created` | A new lead was saved. The response includes `lead_id`, extraction and enrichment outcomes, routing status, and routing reason. |
| `200 OK` with `duplicate: true` | The same normalized message already exists. The response returns the existing lead ID and its processing state. |
| `400 Bad Request` | The request is invalid. For example, `raw_text` is missing, blank, or non-string, or `source` is unsupported. |

Supported sources are `email`, `form`, `dm`, and `transcript`. The sample has no reply email, so its expected route after successful extraction is `NEEDS_REVIEW`. To check deduplication, resend the exact same body. In PowerShell, rerun only the curl pipeline to reuse `$lead`. To create another lead, change the message text.

## Try the dashboard

1. **Submit a lead.** Go to **Add Leads → Single Lead**, choose a sample preset, and click **Process Lead**. Use **View Lead** to inspect the result.
2. **Upload a CSV.** Go to **Add Leads → CSV Upload**. Watch the batch progress and per-row outcomes. Refresh during processing to reopen the same batch without uploading again.
3. **Review a lead.** In **Inbox → Needs Review**, open a lead, inspect the routing reason, and edit its extracted fields if needed. Approve or reject it. The details show the original evidence and the review history.
4. **Export a filtered list.** Select an Inbox filter such as **Approved** and click **Export CSV**. The export follows the active filter.
5. **Test outbound delivery.** In **Settings → Outbound Webhook**, save a public HTTPS receiver URL you control. Approve a fresh synthetic review lead and check the receiver for a POST. Open the lead’s **Webhook attempts** to confirm `DELIVERED` and a `2xx` response. Use **Retry Webhook** if delivery failed, and clear the test destination when finished.

### Sample CSV

Save this as `sample-leads.csv`. The `external_id` column is optional. The middle row intentionally uses an invalid source so you can see how the batch handles a row-level error and continues.

```csv
source,raw_text,external_id
email,"Hi, I'm Maya from Juniper Studio. We'd like a demo for automating invoice approvals.",sample-01
invalid-source,"This row should show a validation error.",sample-02
dm,"Hi, I'm Dev. Can you help us with a billing issue?",sample-03
```

## How it works

1. **Intake and deduplication.** All three intake channels share validation and persistence. The database enforces one canonical lead per normalized message, including simultaneous submissions. The original message is retained for review.
2. **Structured extraction.** Gemini extracts contact, company, intent, urgency, budget, summary, and confidence. The backend validates the result, preserves absent values as `null`, and computes `missing_fields`. If extraction fails, the raw lead remains saved and can be reviewed.
3. **Live enrichment.** The backend checks the email domain’s MX records, flags known free-email providers, and checks the company website over HTTPS. MX verifies the domain’s mail configuration. Each lookup records its own result, error, or reason for being skipped.
4. **Deterministic routing.** Sales and partnership inquiries can qualify at confidence `0.75` or higher with a usable contact email and either verified business-domain MX or a live company website. Legitimate free-email inquiries, support requests, and uncertain cases go to `NEEDS_REVIEW`. Clear spam and gibberish are rejected.
5. **Review and delivery.** The audit view preserves the original evidence alongside reviewer edits and decisions. A new `AUTO_QUALIFIED` or `APPROVED` transition creates an outbound delivery event. Delivery attempts are tracked separately from the lead’s status, and retries reuse the event ID.

CSV rows are processed sequentially within each batch, with up to two batches running concurrently. CSV, form, and API requests share the same paced Gemini queue. SQLite or Postgres stores batch progress so completed outcomes survive a restart and queued rows can resume.

See [DECISIONS.md](DECISIONS.md) for the design trade-offs, failure handling, and next steps.

## Run locally

**Requirements:** Node.js `24.22.1` and npm. The app uses SQLite by default for local development.

```bash
npm ci
npm run check
```

Create a `.env` file at the project root:

```dotenv
GEMINI_API_KEY=your_gemini_api_key
GEMINI_MODEL=gemini-3.5-flash-lite
```

Start the server:

```bash
node --env-file=.env server.js
```

Open the URL printed by the server, usually `http://localhost:3000`. If PowerShell blocks the `npm.ps1` launcher, use `npm.cmd ci` and `npm.cmd run check`.

To run locally against Postgres, set `DATABASE_URL` to a Postgres connection URL in the server’s environment. If a configured URL is invalid or unreachable, startup fails with an error. Keep `.env`, credentials, and local database files out of Git.

## Deployment

The live demo runs as a single **Render Node Web Service** serving the frontend and API, with **Neon Postgres** for durable storage.

| Setting | Value |
|---|---|
| Runtime | Node `24.22.1`, pinned in `.node-version` |
| Build command | `npm ci` |
| Start command | `npm start` |
| Database | Neon Postgres via `DATABASE_URL` |
| Extraction | Gemini via `GEMINI_API_KEY` and `GEMINI_MODEL=gemini-3.5-flash-lite` |
| Environment | `NODE_ENV=production` |

Set deployment secrets in Render’s environment settings. The server listens on the port assigned through `PORT`, and test-only provider and loopback modes remain disabled in production.