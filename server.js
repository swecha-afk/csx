const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = process.env.CSX_DB_PATH || path.join(DATA_DIR, 'leads.sqlite');
const PORT = Number(process.env.PORT || 3000);
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_RAW_TEXT_CHARS = 100_000;
const MAX_CSV_BYTES = 2 * 1024 * 1024;
const MAX_CSV_ROWS = 500;
const SOURCES = new Set(['email', 'form', 'dm', 'transcript']);
const DEDUPE_SCHEMA_VERSION = 2;

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS leads (
    lead_id TEXT PRIMARY KEY,
    source TEXT NOT NULL CHECK (source IN ('email', 'form', 'dm', 'transcript')),
    raw_text TEXT NOT NULL,
    external_id TEXT,
    created_at TEXT NOT NULL
  );
`);

function normalizeRawText(rawText) {
  return rawText.replace(/\r\n?/g, '\n').trim();
}

function migrateDedupeSchema() {
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = new Set(db.prepare('PRAGMA table_info(leads)').all().map((column) => column.name));
    if (!columns.has('raw_text_key')) db.exec('ALTER TABLE leads ADD COLUMN raw_text_key TEXT');
    if (!columns.has('dedupe_canonical')) {
      db.exec('ALTER TABLE leads ADD COLUMN dedupe_canonical INTEGER NOT NULL DEFAULT 1');
    }

    const schemaVersion = db.prepare('PRAGMA user_version').get().user_version;
    if (schemaVersion < DEDUPE_SCHEMA_VERSION) {
      const rows = db.prepare(
        'SELECT rowid, lead_id, raw_text FROM leads ORDER BY created_at ASC, rowid ASC'
      ).all();
      const seen = new Set();
      const update = db.prepare(
        'UPDATE leads SET raw_text_key = ?, dedupe_canonical = ? WHERE lead_id = ?'
      );
      for (const row of rows) {
        const key = normalizeRawText(row.raw_text);
        const canonical = seen.has(key) ? 0 : 1;
        seen.add(key);
        update.run(key, canonical, row.lead_id);
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS leads_raw_text_key_canonical_unique
          ON leads(raw_text_key) WHERE dedupe_canonical = 1;
        PRAGMA user_version = ${DEDUPE_SCHEMA_VERSION};
      `);
    } else {
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS leads_raw_text_key_canonical_unique
          ON leads(raw_text_key) WHERE dedupe_canonical = 1;
      `);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

migrateDedupeSchema();

const insertLead = db.prepare(
  `INSERT INTO leads (lead_id, source, raw_text, external_id, created_at, raw_text_key, dedupe_canonical)
   VALUES (?, ?, ?, ?, ?, ?, 1)
   ON CONFLICT(raw_text_key) WHERE dedupe_canonical = 1 DO NOTHING`
);
const findCanonicalLead = db.prepare(
  'SELECT lead_id, source, raw_text, external_id, created_at FROM leads WHERE raw_text_key = ? AND dedupe_canonical = 1 ORDER BY created_at ASC, rowid ASC LIMIT 1'
);

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

function fail(res, status, code, message) {
  sendJson(res, status, { error: { code, message } });
}

async function readBody(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'BODY_TOO_LARGE', 'Request body exceeds the allowed size.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function validateLead(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'INVALID_JSON_BODY', 'Request body must be a JSON object.');
  }
  if (typeof input.raw_text !== 'string' || input.raw_text.trim().length === 0) {
    throw new HttpError(400, 'INVALID_RAW_TEXT', 'raw_text is required and must be a non-blank string.');
  }
  if (input.raw_text.length > MAX_RAW_TEXT_CHARS) {
    throw new HttpError(413, 'RAW_TEXT_TOO_LARGE', `raw_text must be ${MAX_RAW_TEXT_CHARS} characters or fewer.`);
  }
  if (typeof input.source !== 'string' || !SOURCES.has(input.source)) {
    throw new HttpError(400, 'INVALID_SOURCE', 'source must be one of: email, form, dm, transcript.');
  }
  if (input.external_id !== undefined && input.external_id !== null && typeof input.external_id !== 'string') {
    throw new HttpError(400, 'INVALID_EXTERNAL_ID', 'external_id must be a string when provided.');
  }
  if (typeof input.external_id === 'string' && input.external_id.length > 500) {
    throw new HttpError(400, 'INVALID_EXTERNAL_ID', 'external_id must be 500 characters or fewer.');
  }
  return {
    source: input.source,
    raw_text: input.raw_text,
    external_id: input.external_id ?? null,
  };
}

function persistLead(input) {
  const lead = validateLead(input);
  const rawTextKey = normalizeRawText(lead.raw_text);
  const record = {
    lead_id: randomUUID(),
    source: lead.source,
    raw_text: lead.raw_text,
    external_id: lead.external_id,
    created_at: new Date().toISOString(),
  };
  const result = insertLead.run(
    record.lead_id, record.source, record.raw_text, record.external_id, record.created_at, rawTextKey
  );
  if (result.changes === 1) return { ...record, duplicate: false };

  const existing = findCanonicalLead.get(rawTextKey);
  if (!existing) throw new Error('Deduplication conflict occurred without a canonical lead.');
  return { ...existing, duplicate: true };
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let state = 'start';
  let line = 1;
  let rowLine = 1;
  let recordTouched = false;
  let error = null;

  const finishField = () => { row.push(field); field = ''; state = 'start'; };
  const finishRow = () => {
    finishField();
    if (row.some((value) => value.length > 0)) rows.push({ line: rowLine, values: row });
    row = [];
    rowLine = line + 1;
    recordTouched = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (state === 'quoted') {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; }
        else state = 'afterQuote';
      } else {
        field += ch;
        if (ch === '\n') line += 1;
        else if (ch === '\r' && text[i + 1] !== '\n') line += 1;
      }
      recordTouched = true;
      continue;
    }
    if (state === 'afterQuote') {
      if (ch === ',') { finishField(); recordTouched = true; continue; }
      if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i += 1;
        finishRow(); line += 1; rowLine = line; continue;
      }
      error = { line, message: 'Unexpected character after a closing quote; later record boundaries may be ambiguous.' };
      break;
    }
    if (state === 'start' && ch === '"') { state = 'quoted'; recordTouched = true; continue; }
    if (ch === ',') { finishField(); recordTouched = true; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      finishRow(); line += 1; rowLine = line; continue;
    }
    if (ch === '"') {
      error = { line, message: 'Quote inside an unquoted field; later record boundaries may be ambiguous.' };
      break;
    }
    field += ch;
    state = 'unquoted';
    recordTouched = true;
  }

  if (!error && state === 'quoted') {
    error = { line: rowLine, message: 'Unclosed quoted field at end of file; following record boundaries cannot be recovered.' };
  }
  if (!error && (recordTouched || row.length > 0 || field.length > 0 || state === 'afterQuote')) finishRow();
  return { rows, error };
}

function validateCsvHeader(row) {
  if (!row) throw new HttpError(400, 'CSV_HEADER_REQUIRED', 'CSV must include a header row.');
  const normalized = row.values.map((value) => value.trim());
  const required = ['source', 'raw_text'];
  const missing = required.filter((name) => !normalized.includes(name));
  if (missing.length) throw new HttpError(400, 'CSV_HEADERS_INVALID', `CSV is missing required header(s): ${missing.join(', ')}.`);
  if (normalized.some((name) => !['source', 'raw_text', 'external_id'].includes(name))) {
    throw new HttpError(400, 'CSV_HEADERS_INVALID', 'CSV headers may only be source, raw_text, and optional external_id.');
  }
  if (new Set(normalized).size !== normalized.length) {
    throw new HttpError(400, 'CSV_HEADERS_INVALID', 'CSV headers must not contain duplicates.');
  }
  return normalized;
}

function serveStatic(res, pathname) {
  const routes = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/index.html': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  };
  const entry = routes[pathname];
  if (!entry) return false;
  const [file, contentType] = entry;
  const body = fs.readFileSync(path.join(PUBLIC_DIR, file));
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; connect-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  });
  res.end(body);
  return true;
}

const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  if (req.method === 'POST' && pathname === '/api/ingest') {
    try {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
      }
      const body = await readBody(req, MAX_JSON_BYTES);
      let payload;
      try { payload = JSON.parse(body); }
      catch { throw new HttpError(400, 'MALFORMED_JSON', 'Request body must contain valid JSON.'); }
      const record = persistLead(payload);
      sendJson(res, record.duplicate ? 200 : 201, {
        lead_id: record.lead_id,
        source: record.source,
        created_at: record.created_at,
        duplicate: record.duplicate,
      });
    } catch (error) {
      if (error instanceof HttpError) return fail(res, error.status, error.code, error.message);
      console.error('Lead persistence failed:', error.message);
      return fail(res, 503, 'PERSISTENCE_FAILED', 'Lead could not be saved. Please retry.');
    }
    return;
  }
  if (req.method === 'POST' && pathname === '/api/bulk-ingest') {
    try {
      if (!/^text\/csv(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be text/csv.');
      }
      const csv = await readBody(req, MAX_CSV_BYTES);
      const parsed = parseCsv(csv.replace(/^\uFEFF/, ''));
      const header = validateCsvHeader(parsed.rows[0]);
      const indexes = Object.fromEntries(header.map((name, index) => [name, index]));
      const dataRows = parsed.rows.slice(1);
      if (dataRows.length > MAX_CSV_ROWS) throw new HttpError(413, 'TOO_MANY_ROWS', `CSV may contain at most ${MAX_CSV_ROWS} data rows.`);
      const results = [];
      for (const csvRow of dataRows) {
        const payload = {
          source: csvRow.values[indexes.source],
          raw_text: csvRow.values[indexes.raw_text],
          ...(indexes.external_id !== undefined ? { external_id: csvRow.values[indexes.external_id] || null } : {}),
        };
        try {
          if (csvRow.values.length !== header.length) {
            throw new HttpError(400, 'CSV_COLUMN_COUNT', `Expected ${header.length} columns but found ${csvRow.values.length}.`);
          }
          const record = persistLead(payload);
          results.push({
            line: csvRow.line,
            status: record.duplicate ? 'duplicate' : 'saved',
            lead_id: record.lead_id,
            duplicate: record.duplicate,
          });
        } catch (error) {
          if (!(error instanceof HttpError)) throw error;
          results.push({ line: csvRow.line, status: 'error', error: { code: error.code, message: error.message } });
        }
      }
      if (parsed.error) results.push({ line: parsed.error.line, status: 'error', error: { code: 'CSV_PARSE_ERROR', message: parsed.error.message } });
      sendJson(res, 200, {
        results,
        saved_count: results.filter((item) => item.status === 'saved').length,
        duplicate_count: results.filter((item) => item.status === 'duplicate').length,
        error_count: results.filter((item) => item.status === 'error').length,
        ...(parsed.error ? { recovery: 'Records parsed before the error were processed. Content after the ambiguous record boundary was not processed.' } : {}),
      });
    } catch (error) {
      if (error instanceof HttpError) return fail(res, error.status, error.code, error.message);
      console.error('CSV persistence failed:', error.message);
      return fail(res, 503, 'PERSISTENCE_FAILED', 'One or more leads could not be saved because of a database error.');
    }
    return;
  }
  if (req.method === 'GET' && serveStatic(res, pathname)) return;
  fail(res, 404, 'NOT_FOUND', 'Route not found.');
});

async function handleListenError(error) {
  if (error.code === 'EADDRINUSE') {
    let csxAlreadyRunning = false;
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1000) });
      const page = await response.text();
      csxAlreadyRunning = response.ok && page.includes('<title>ChiSquareX | Lead intake</title>');
    } catch {
      // The port may belong to another process or may not be reachable over loopback.
    }

    if (csxAlreadyRunning) {
      console.log(`ChiSquareX is already running at http://localhost:${PORT}; the existing server was left unchanged.`);
      db.close();
      return;
    }

    console.error(`Cannot start ChiSquareX: port ${PORT} is already in use by another process.`);
    console.error('Stop that process or set PORT to an unused port, for example in PowerShell: $env:PORT=3001; node server.js');
  } else {
    console.error(`Cannot start ChiSquareX: ${error.message}`);
  }
  db.close();
  process.exitCode = 1;
}

server.on('error', (error) => { void handleListenError(error); });
server.listen(PORT, '0.0.0.0', () => console.log(`CSX intake listening on http://localhost:${PORT}`));

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
