'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { Client, types } = require('pg');

// PostgreSQL COUNT(*) and other int8 values stay numeric like node:sqlite.
types.setTypeParser(20, (value) => Number(value));

const HEADER_BYTES = 8;
let client = null;
let connecting = null;
const oversizedResults = new Map();

function writePayload(shared, payload, state = 1) {
  const header = new Int32Array(shared, 0, 2);
  const bytes = Buffer.from(JSON.stringify(payload));
  if (bytes.length > shared.byteLength - HEADER_BYTES) {
    oversizedResults.set(payload.id, bytes);
    Atomics.store(header, 1, bytes.length);
    Atomics.store(header, 0, 2);
    Atomics.notify(header, 0);
    return;
  }
  new Uint8Array(shared, HEADER_BYTES, bytes.length).set(bytes);
  Atomics.store(header, 1, bytes.length);
  Atomics.store(header, 0, state);
  Atomics.notify(header, 0);
}

async function getClient() {
  if (client) return client;
  if (connecting) return connecting;
  connecting = (async () => {
    const next = new Client({
      connectionString: workerData.connectionString,
      connectionTimeoutMillis: 15000,
      keepAlive: true,
      application_name: 'csx-lead-triage',
    });
    next.on('error', () => {
      if (client === next) client = null;
    });
    await next.connect();
    client = next;
    return next;
  })();
  try {
    return await connecting;
  } finally {
    connecting = null;
  }
}

async function handle(message) {
  if (message.kind === 'read-large-result') {
    const bytes = oversizedResults.get(message.id);
    if (!bytes) {
      writePayload(message.shared, { id: message.id, ok: false, error: { code: 'RESULT_EXPIRED' } }, -1);
      return;
    }
    oversizedResults.delete(message.id);
    new Uint8Array(message.shared, HEADER_BYTES, bytes.length).set(bytes);
    const header = new Int32Array(message.shared, 0, 2);
    Atomics.store(header, 1, bytes.length);
    Atomics.store(header, 0, 1);
    Atomics.notify(header, 0);
    return;
  }

  try {
    const activeClient = await getClient();
    const result = message.params.length
      ? await activeClient.query(message.sql, message.params)
      : await activeClient.query(message.sql);
    const finalResult = Array.isArray(result) ? result.at(-1) : result;
    writePayload(message.shared, {
      id: message.id,
      ok: true,
      result: {
        rows: finalResult?.rows || [],
        rowCount: finalResult?.rowCount ?? 0,
      },
    });
  } catch (error) {
    writePayload(message.shared, {
      id: message.id,
      ok: false,
      error: { code: error?.code || 'POSTGRES_QUERY_FAILED' },
    }, -1);
    if (client && client._ending) client = null;
  }
}

parentPort.on('message', (message) => { void handle(message); });
