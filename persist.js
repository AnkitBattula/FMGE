// Persistent state for Render free tier.
//
// The free Web Service has an ephemeral disk and sleeps after inactivity, so
// TDLib's session database would be lost on every restart. This module keeps a
// compressed snapshot of the TDLib database in:
//   1. Render Key Value (Redis-compatible, REDIS_URL / KEY_VALUE_URL) - fast
//      primary store (25 MB plan, so snapshots are capped and base64 encoded).
//   2. Render Postgres (DATABASE_URL) - durable fallback store (1 GB plan,
//      expires after 30 days on the free tier).
// If neither is configured the server simply falls back to local disk.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const SNAPSHOT_KEY = 'fmge:telegram:session:v1';
// Earlier deployments stored the snapshot under this key. Read it too so an
// existing saved Telegram session survives the ARISE -> FMGE key rename.
const LEGACY_SNAPSHOT_KEYS = ['arise:telegram:session:v1'];
const MAX_REDIS_BASE64_BYTES = 20 * 1024 * 1024;

let redisModule;
let redisClient = null;
let redisInit = null;
// After a connection failure, wait before trying Key Value again instead of
// disabling it for the whole process lifetime.
let redisRetryAfter = 0;
const REDIS_RETRY_DELAY_MS = 60_000;
const MAX_SNAPSHOT_RAW_BYTES = 64 * 1024 * 1024;

let pgModule;
let pgPool = null;
let pgInit = null;
let pgDisabled = false;

function redisUrl() {
  return String(process.env.REDIS_URL || process.env.KEY_VALUE_URL || '').trim();
}

function databaseUrl() {
  return String(process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
}

function log(message, error) {
  console.error(`[persist] ${message}${error ? `: ${error?.message || error}` : ''}`);
}

async function getRedis() {
  const url = redisUrl();
  if (!url) return null;
  if (redisClient?.isReady) return redisClient;
  if (Date.now() < redisRetryAfter) return null;
  if (!redisInit) {
    redisInit = (async () => {
      try {
        redisModule = redisModule || require('redis');
        const client = redisClient && redisClient.isOpen ? redisClient : redisModule.createClient({
          url,
          disableOfflineQueue: true,
          socket: { connectTimeout: 5000, reconnectStrategy: retries => (retries < 3 ? 1000 : false) },
        });
        if (!client.listenerCount('error')) client.on('error', error => { if (process.env.DEBUG_PERSIST) log('Redis error', error); });
        if (!client.isOpen) await client.connect();
        redisClient = client;
        redisRetryAfter = 0;
        console.log('[persist] Connected to Render Key Value.');
        return client;
      } catch (error) {
        log('Key Value unavailable, continuing without it for now', error);
        redisRetryAfter = Date.now() + REDIS_RETRY_DELAY_MS;
        redisInit = null;
        return null;
      }
    })();
  }
  const client = await redisInit;
  if (!client) return null;
  if (!client.isReady) {
    try { await client.connect(); } catch { return null; }
  }
  return client;
}

async function ensurePg() {
  if (pgDisabled) return null;
  const url = databaseUrl();
  if (!url) return null;
  if (pgInit) return pgInit;
  pgInit = (async () => {
    try {
      pgModule = pgModule || require('pg');
      const needsSsl = /sslmode=require|ssl=true/i.test(url);
      const pool = new pgModule.Pool({
        connectionString: url,
        max: 2,
        connectionTimeoutMillis: 6000,
        idleTimeoutMillis: 30000,
        ...(needsSsl ? { ssl: { rejectUnauthorized: false } } : {}),
      });
      pool.on('error', error => { if (process.env.DEBUG_PERSIST) log('Postgres pool error', error); });
      await pool.query(`
        CREATE TABLE IF NOT EXISTS app_state (
          key text PRIMARY KEY,
          value bytea NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      pgPool = pool;
      console.log('[persist] Connected to Render Postgres.');
      return pool;
    } catch (error) {
      log('Postgres unavailable, continuing without it', error);
      pgDisabled = true;
      return null;
    }
  })();
  return pgInit;
}

// --- Snapshot archive format ------------------------------------------------
// gzip( JSON header line + "\n" + raw file bytes concatenated )
function packDirectory(dir) {
  const files = [];
  let totalBytes = 0;
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const full = path.join(dir, entry.name);
      const stat = fs.statSync(full);
      totalBytes += stat.size;
      if (totalBytes > MAX_SNAPSHOT_RAW_BYTES) {
        log(`Telegram database is larger than ${Math.round(MAX_SNAPSHOT_RAW_BYTES / (1024 * 1024))} MB; skipping snapshot to avoid running out of memory`);
        return null;
      }
      files.push({ name: entry.name, size: stat.size, data: fs.readFileSync(full) });
    }
  }
  const header = Buffer.from(JSON.stringify({
    v: 1,
    savedAt: new Date().toISOString(),
    files: files.map(file => ({ name: file.name, size: file.size })),
  }) + '\n', 'utf8');
  const archive = Buffer.concat([header, ...files.map(file => file.data)]);
  return zlib.gzipSync(archive, { level: 9 });
}

function unpackDirectory(archive, dir) {
  const raw = zlib.gunzipSync(archive);
  const newline = raw.indexOf(0x0a);
  if (newline === -1) throw new Error('Snapshot archive is missing its header.');
  const header = JSON.parse(raw.subarray(0, newline).toString('utf8'));
  if (!header || header.v !== 1 || !Array.isArray(header.files)) throw new Error('Snapshot archive has an unsupported format.');
  let offset = newline + 1;
  const tempDir = `${dir}.restore-${crypto.randomBytes(6).toString('hex')}`;
  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.mkdirSync(tempDir, { recursive: true });
  try {
    for (const file of header.files) {
      const name = String(file?.name || '');
      const size = Number(file?.size || 0);
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name === '.' || name === '..') throw new Error('Snapshot contains an invalid file name.');
      if (!Number.isSafeInteger(size) || size < 0 || offset + size > raw.length) throw new Error('Snapshot file sizes are inconsistent.');
      fs.writeFileSync(path.join(tempDir, name), raw.subarray(offset, offset + size));
      offset += size;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.renameSync(tempDir, dir);
    return { savedAt: header.savedAt || null, files: header.files.length, bytes: archive.length };
  } catch (error) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw error;
  }
}

async function uploadSnapshot(archive) {
  const results = { keyValue: false, postgres: false };
  if (archive.length * 4 / 3 <= MAX_REDIS_BASE64_BYTES) {
    try {
      const base64 = archive.toString('base64');
      const redis = await getRedis();
      if (redis) {
        await redis.set(SNAPSHOT_KEY, base64);
        results.keyValue = true;
      }
    } catch (error) {
      log('Could not store session snapshot in Key Value', error);
    }
  } else {
    log('Session snapshot is too large for the 25 MB Key Value plan; skipping it there');
  }
  try {
    const pool = await ensurePg();
    if (pool) {
      await pool.query(
        `INSERT INTO app_state (key, value, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [SNAPSHOT_KEY, archive],
      );
      results.postgres = true;
    }
  } catch (error) {
    log('Could not store session snapshot in Postgres', error);
  }
  return results;
}

async function saveSnapshot(databaseDir) {
  if (!fs.existsSync(databaseDir)) return null;
  const archive = packDirectory(databaseDir);
  if (!archive) return null;
  const results = await uploadSnapshot(archive);
  if (results.keyValue || results.postgres) {
    console.log(`[persist] Telegram session snapshot saved (${archive.length} bytes; key-value=${results.keyValue}, postgres=${results.postgres}).`);
  }
  return { bytes: archive.length, ...results };
}

async function downloadSnapshot() {
  const keys = [SNAPSHOT_KEY, ...LEGACY_SNAPSHOT_KEYS];
  try {
    const redis = await getRedis();
    if (redis) {
      for (const key of keys) {
        const stored = await redis.get(key);
        if (!stored) continue;
        // Copy legacy snapshots to the new key so future saves/reads use it.
        if (key !== SNAPSHOT_KEY) {
          try { await redis.set(SNAPSHOT_KEY, stored); } catch { /* non-fatal */ }
          console.log(`[persist] Migrated Telegram session snapshot from legacy key ${key}.`);
        }
        return { source: 'key-value', archive: Buffer.from(String(stored), 'base64') };
      }
    }
  } catch (error) {
    log('Could not read session snapshot from Key Value', error);
  }
  try {
    const pool = await ensurePg();
    if (pool) {
      for (const key of keys) {
        const result = await pool.query('SELECT value FROM app_state WHERE key = $1', [key]);
        if (!result.rows[0]?.value) continue;
        if (key !== SNAPSHOT_KEY) {
          try {
            await pool.query(
              `INSERT INTO app_state (key, value, updated_at) VALUES ($1, $2, now())
               ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
              [SNAPSHOT_KEY, result.rows[0].value],
            );
          } catch { /* non-fatal */ }
          console.log(`[persist] Migrated Telegram session snapshot from legacy Postgres key ${key}.`);
        }
        return { source: 'postgres', archive: Buffer.from(result.rows[0].value) };
      }
    }
  } catch (error) {
    log('Could not read session snapshot from Postgres', error);
  }
  return null;
}

async function restoreSnapshot(databaseDir) {
  const found = await downloadSnapshot();
  if (!found) {
    console.log('[persist] No saved Telegram session found; a fresh sign-in may be required.');
    return null;
  }
  try {
    const info = unpackDirectory(found.archive, databaseDir);
    console.log(`[persist] Restored Telegram session from ${found.source} (saved ${info.savedAt || 'unknown'}, ${info.files} files, ${info.bytes} bytes).`);
    return { source: found.source, ...info };
  } catch (error) {
    log(`Could not restore session snapshot from ${found.source}`, error);
    return null;
  }
}

async function incrementCounter(key, windowSeconds) {
  try {
    const redis = await getRedis();
    if (!redis) return null;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, windowSeconds);
    const ttl = await redis.ttl(key);
    return { count, ttl };
  } catch {
    return null;
  }
}

async function closePersistence() {
  try { if (redisClient?.isOpen) await redisClient.quit(); } catch { /* ignore */ }
  try { if (pgPool) await pgPool.end(); } catch { /* ignore */ }
  redisClient = null;
  pgPool = null;
  redisInit = null;
  pgInit = null;
}

module.exports = {
  saveSnapshot,
  restoreSnapshot,
  incrementCounter,
  closePersistence,
  hasKeyValue: () => Boolean(redisUrl()),
  hasPostgres: () => Boolean(databaseUrl()),
};
