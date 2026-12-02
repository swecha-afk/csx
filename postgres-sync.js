'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

const HEADER_BYTES = 8;
const INITIAL_RESULT_BYTES = 64 * 1024;
const QUERY_TIMEOUT_MS = 60000;

function normalizeConnectionString(value) {
  let parsed;
  try { parsed = new URL(value); }
  catch { throw new Error('DATABASE_URL is set but is not a valid PostgreSQL connection URL.'); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || !parsed.username || !parsed.pathname || parsed.pathname === '/') {
    throw new Error('DATABASE_URL is set but must include a PostgreSQL host, user, and database name.');
  }
  // Neon requires TLS. node-postgres recommends verify-full rather than require.
  parsed.searchParams.set('sslmode', 'verify-full');
  return parsed.toString();
}

class PostgresSyncDatabase {
  constructor(connectionString) {
    this.nextId = 1;
    this.closed = false;
    this.worker = new Worker(path.join(__dirname, 'postgres-worker.js'), {
      workerData: { connectionString: normalizeConnectionString(connectionString) },
    });
    this.worker.unref();
    try {
      this.exec('SELECT 1');
    } catch {
      this.close();
      throw new Error('DATABASE_URL is set, but PostgreSQL could not be reached. Verify the Neon pooled URL, credentials, SSL, and network access. SQLite fallback is disabled.');
    }
    this.worker.ref();
  }

  prepare(sql) {
    const query = convertPlaceholders(sql);
    return {
      all: (...params) => this.query(query, params).rows,
      get: (...params) => this.query(query, params).rows[0],
      run: (...params) => ({ changes: this.query(query, params).rowCount }),
    };
  }

  exec(sql) {
    const normalized = /^\s*BEGIN\s+IMMEDIATE\s*;?\s*$/i.test(sql) ? 'BEGIN' : sql;
    return this.query(normalized, []);
  }

  query(sql, params) {
    if (this.closed) throw new Error('PostgreSQL database is closed.');
    const id = this.nextId++;
    const firstBuffer = new SharedArrayBuffer(HEADER_BYTES + INITIAL_RESULT_BYTES);
    let shared = firstBuffer;
    let payload = this.dispatchAndWait(id, sql, params, shared);
    if (payload?.needsLargeBuffer) {
      shared = new SharedArrayBuffer(HEADER_BYTES + payload.length);
      payload = this.dispatchAndWait(id, null, null, shared, true);
    }
    if (!payload?.ok) throw Object.assign(new Error('PostgreSQL query failed.'), { code: payload?.error?.code || 'POSTGRES_QUERY_FAILED' });
    return payload.result;
  }

  dispatchAndWait(id, sql, params, shared, readLargeResult = false) {
    const header = new Int32Array(shared, 0, 2);
    this.worker.postMessage(readLargeResult
      ? { id, kind: 'read-large-result', shared }
      : { id, kind: 'query', sql, params, shared });
    const wait = Atomics.wait(header, 0, 0, QUERY_TIMEOUT_MS);
    if (wait === 'timed-out') throw new Error('PostgreSQL query timed out.');
    const state = Atomics.load(header, 0);
    const length = Atomics.load(header, 1);
    if (state === 2) return { needsLargeBuffer: true, length };
    const bytes = Buffer.from(new Uint8Array(shared, HEADER_BYTES, length));
    return JSON.parse(bytes.toString('utf8'));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    void this.worker.terminate();
  }
}

function convertPlaceholders(sql) {
  let index = 0;
  return sql.replace(/\?/g, () => `$${++index}`);
}

module.exports = { PostgresSyncDatabase };
