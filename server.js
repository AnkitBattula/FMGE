const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');
const tls = require('node:tls');
const crypto = require('node:crypto');
const persist = require('./persist');

const root = __dirname;
const envPath = path.join(root, '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}
// Also load telegram credentials from telegram-web/.env if it exists
const telegramEnvPath = path.join(root, 'telegram-web', '.env');
if (fs.existsSync(telegramEnvPath)) {
  for (const line of fs.readFileSync(telegramEnvPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

// Telegram API credentials come from private environment variables / .env only.
// Never hardcode them in source: this repository may be public.
const resolveTelegramApiId = () => String(process.env.TELEGRAM_API_ID || '').trim();
const resolveTelegramApiHash = () => String(process.env.TELEGRAM_API_HASH || '').trim();
const hasTelegramApiCredentials = () => {
  const id = Number(resolveTelegramApiId());
  const hash = resolveTelegramApiHash();
  return Number.isInteger(id) && id > 0 && hash.length > 0 && !/^__.*__$/.test(hash);
};

const port = Number(process.env.PORT || 3000);
const dataDir = process.env.TDLIB_DATA_DIR ? path.resolve(process.env.TDLIB_DATA_DIR) : path.join(root, 'data');
const databaseDir = path.join(dataDir, 'database');
const publicDir = path.join(root, 'public');
// Changes on every boot, so signed browser sessions created before a restart no
// longer satisfy the license gate. The Telegram session still resumes from the
// persisted TDLib snapshot; only the CGAuth license key has to be entered again.
const BOOT_ID = crypto.randomBytes(12).toString('hex');
const REQUIRE_LICENSE_RELOGIN = /^(true|1|yes)$/i.test(String(process.env.LICENSE_REQUIRE_LOGIN_AFTER_RESTART || 'false').trim());
// TESTING ONLY: set LICENSE_AUTH_DISABLED=true to skip the CGAuth license gate
// (e.g. to test Telegram login/OTP without a license key). Never enable in production.
const LICENSE_AUTH_DISABLED = /^(true|1|yes)$/i.test(String(process.env.LICENSE_AUTH_DISABLED || '').trim());
// By default resume the saved Telegram session across restarts/wakes so users
// are not asked for a new OTP every time the free Render service sleeps. Set
// OTP_ONLY_LOGIN=true only when you explicitly want a fresh OTP on every boot.
const OTP_ONLY_LOGIN = /^(true|1|yes)$/i.test(String(process.env.OTP_ONLY_LOGIN || '').trim());
let otpRequestedThisBoot = false;
const SNAPSHOT_INTERVAL_MS = Math.max(30_000, Number(process.env.SESSION_SNAPSHOT_INTERVAL_MS) || 5 * 60 * 1000);
// Pre-download a small head start of each course video at low priority, as
// soon as Telegram is signed in and when the library is listed. Keep this
// small (2 MB) so one video's metadata download never hogs bandwidth needed
// by the video a student is actually playing. Set VIDEO_PREFETCH_MB=0 to
// disable.
// The Telegram lecture MP4s are several hours long, so their MP4 index (the
// `moov` atom at the start of the file) is 6-16 MB. A browser cannot start
// playback until it has received the whole index. warmCourseVideos() therefore
// parses the moov size from the first bytes of each video and pre-downloads
// that head (plus a little mdat) at low priority, so pressing play starts
// immediately. VIDEO_PREFETCH_MB is only the fallback/cap used when the box
// header cannot be parsed; VIDEO_PREFETCH_EXTRA_MB is cached after the moov.
const rawPrefetchMb = Number(process.env.VIDEO_PREFETCH_MB || 8);
const PREFETCH_BYTES = Number.isFinite(rawPrefetchMb) && rawPrefetchMb > 0 ? Math.round(rawPrefetchMb * 1024 * 1024) : 0;
const rawPrefetchExtraMb = Number(process.env.VIDEO_PREFETCH_EXTRA_MB ?? 2);
const PREFETCH_EXTRA_BYTES = Number.isFinite(rawPrefetchExtraMb) && rawPrefetchExtraMb >= 0 ? Math.round(rawPrefetchExtraMb * 1024 * 1024) : 2 * 1024 * 1024;
const rawMaxPrefetchMb = Number(process.env.VIDEO_PREFETCH_MAX_MB || 32);
const MAX_PREFETCH_BYTES = Number.isFinite(rawMaxPrefetchMb) && rawMaxPrefetchMb > 0 ? Math.round(rawMaxPrefetchMb * 1024 * 1024) : 32 * 1024 * 1024;
const PREFETCH_PROBE_BYTES = 256 * 1024;
// Background head prefetch runs above TDLib's default priority so the MP4
// index is ready as soon as possible after a wake/restart, but below active
// playback (32) so a student's video always wins the bandwidth.
const PREFETCH_PRIORITY = 24;
// Playback downloads are fetched from Telegram in bounded pieces just ahead
// of the player instead of requesting the whole rest of a 600 MB file at
// once. This lets playback start while later pieces are still downloading and
// stops wasted download far beyond what the player has buffered.
const rawStreamChunkMb = Number(process.env.VIDEO_STREAM_CHUNK_MB || 8);
const STREAM_CHUNK_BYTES = Number.isFinite(rawStreamChunkMb) && rawStreamChunkMb > 0
  ? Math.max(256 * 1024, Math.round(rawStreamChunkMb * 1024 * 1024))
  : 8 * 1024 * 1024;
// Keep each HTTP response bounded, but large enough that the browser receives
// the whole moov index and the first media data in ONE continuous response
// instead of waiting for many 2 MB range round-trips. 24 MB keeps disk/RAM
// usage small while avoiding stalls during startup and seeking.
const rawHttpRangeMb = Number(process.env.VIDEO_HTTP_RANGE_MB || 24);
const HTTP_RANGE_BYTES = Number.isFinite(rawHttpRangeMb) && rawHttpRangeMb > 0
  ? Math.max(256 * 1024, Math.round(rawHttpRangeMb * 1024 * 1024))
  : 24 * 1024 * 1024;
// Once nobody is watching a video for this long, drop its cached TDLib
// download so the free Render disk does not fill up, then re-prefetch its
// head so the next play is instant again. Kept at 5 minutes so a short pause
// does not throw away the buffered position.
const MEDIA_IDLE_DELETE_MS = Math.max(15_000, Number(process.env.MEDIA_IDLE_DELETE_MS) || 5 * 60 * 1000);
let warmTimer = null;
let client;
let authState = null;
let activeRequests = 0;
let snapshotTask = null;
let snapshotTimer = null;
let shutdownStarted = false;
let lastSnapshotAt = 0;
let pendingSnapshot = false;
let snapshotRetryTimer = null;
let lastMediaActivityAt = 0;
let restoredFrom = null;
// With OTP_ONLY_LOGIN we intentionally ignore any saved Telegram session and
// start from a clean TDLib database so every server boot asks for a fresh OTP.
const restorePromise = OTP_ONLY_LOGIN
  ? Promise.resolve(null)
  : persist.restoreSnapshot(databaseDir)
    .then(result => { restoredFrom = result ? result.source : null; return result; })
    .catch(error => { console.error('[persist] Session restore failed:', error?.message || error); return null; });
let freshDatabasePrepared = false;
const credentials = {};
const credentialWaiters = new Map();
const stateWaiters = [];
const promptRetryWaiters = [];
const fileLocks = new Map();
const STREAM_CHUNK_SIZE = 1024 * 1024;
const LICENSE_COOKIE = 'fmge_license';
const LICENSE_SESSION_SECONDS = 12 * 60 * 60;
const licenseAttempts = new Map();
// Course account phone number comes from private environment configuration so
// the login flow skips the phone step and goes straight to asking for the
// Telegram OTP. Never send this value to the browser or include it in API
// responses/logs.
const presetPhone = String(process.env.TELEGRAM_PHONE_NUMBER || '').replace(/[\s()-]/g, '');
const presetPassword = String(process.env.TELEGRAM_PASSWORD || '');
let phoneSubmission = null;

function waitForState(states, timeout = 30_000) {
  if (states.includes(authState)) return Promise.resolve(authState);
  return new Promise((resolve, reject) => {
    const waiter = { states, resolve, reject };
    stateWaiters.push(waiter);
    setTimeout(() => {
      const index = stateWaiters.indexOf(waiter);
      if (index !== -1) stateWaiters.splice(index, 1);
      reject(new Error('Telegram sign-in timed out. Please try again.'));
    }, timeout).unref?.();
  });
}

function invalidPromptMessage(key) {
  return key === 'code'
    ? 'That login code is incorrect. Check Telegram and try again.'
    : 'That two-step verification password is incorrect.';
}

// Called by the tdl login loop when Telegram rejects an OTP/password and asks
// for it again. Rejects the waiting /api/verify-* request immediately instead
// of letting it hang until the 30 second state timeout.
function failPendingPrompt(key) {
  for (let i = promptRetryWaiters.length - 1; i >= 0; i--) {
    const waiter = promptRetryWaiters[i];
    if (waiter.key === key) {
      promptRetryWaiters.splice(i, 1);
      waiter.settle(new Error(invalidPromptMessage(key)));
    }
  }
}

// Resolves when Telegram advances to one of the success states, or rejects as
// soon as Telegram reports that the submitted OTP/password was wrong.
function waitForAuthResult(states, retryKey, timeout = 30_000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const s = stateWaiters.indexOf(stateWaiter);
      if (s !== -1) stateWaiters.splice(s, 1);
      const r = promptRetryWaiters.indexOf(retryWaiter);
      if (r !== -1) promptRetryWaiters.splice(r, 1);
      if (error) reject(error); else resolve(value);
    };
    const stateWaiter = { states, resolve: state => finish(null, state), reject: error => finish(error) };
    const retryWaiter = { key: retryKey, settle: error => finish(error) };
    stateWaiters.push(stateWaiter);
    promptRetryWaiters.push(retryWaiter);
    const timer = setTimeout(() => finish(new Error('Telegram sign-in timed out. Please try again.')), timeout);
    timer.unref?.();
  });
}

async function waitForTelegramReady(timeout = 20_000) {
  if (authState === 'authorizationStateReady') return true;
  try {
    await waitForState(['authorizationStateReady'], timeout);
    return true;
  } catch {
    return false;
  }
}

function setState(state) {
  authState = state;
  if (['authorizationStateWaitPhoneNumber', 'authorizationStateWaitCode', 'authorizationStateWaitPassword'].includes(state)) {
    // The restored snapshot did not contain a usable login; a fresh login is
    // happening now, so it must be snapshotted once it completes.
    restoredFrom = null;
  }
  if (state === 'authorizationStateReady') {
    startMediaCleanupTimer();
    scheduleWarmCourseVideos(1500);
  }
  if (!OTP_ONLY_LOGIN && !restoredFrom && state === 'authorizationStateReady' && Date.now() - lastSnapshotAt > 60_000) {
    // Persist the freshly authorized Telegram session shortly after it becomes
    // ready so a sleep/restart resumes it without another Telegram login.
    // The 60s guard avoids snapshotting again right after a snapshot reopened TDLib.
    scheduleSnapshot('ready', 15_000);
  }
  for (let i = stateWaiters.length - 1; i >= 0; i--) {
    const waiter = stateWaiters[i];
    if (waiter.states.includes(state)) {
      stateWaiters.splice(i, 1);
      waiter.resolve(state);
    }
  }
}

function currentAuthStep() {
  if (authState === 'authorizationStateWaitCode') return 'code';
  if (authState === 'authorizationStateWaitPassword') return 'password';
  if (authState === 'authorizationStateReady') return 'ready';
  return 'phone';
}

function askFor(key, promptState) {
  return new Promise(resolve => {
    credentials[key] = resolve;
    const waiters = credentialWaiters.get(key) || [];
    credentialWaiters.delete(key);
    waiters.forEach(waiter => waiter(resolve));
    setState(promptState);
  });
}

function waitForCredential(key, timeout = 15_000) {
  if (credentials[key]) return Promise.resolve(credentials[key]);
  return new Promise((resolve, reject) => {
    const waiters = credentialWaiters.get(key) || [];
    const waiter = value => { clearTimeout(timer); resolve(value); };
    waiters.push(waiter);
    credentialWaiters.set(key, waiters);
    const timer = setTimeout(() => {
      const remaining = (credentialWaiters.get(key) || []).filter(item => item !== waiter);
      credentialWaiters.set(key, remaining);
      reject(new Error('Telegram sign-in is still initializing. Refresh the page and try again.'));
    }, timeout);
    timer.unref?.();
  });
}

// Submits the phone number and waits for Telegram's next prompt. Concurrent
// callers share one submission so a page reload cannot double-request a code.
function submitPhoneNumber(phone) {
  if (currentAuthStep() !== 'phone') return Promise.resolve(currentAuthStep());
  if (phoneSubmission) return phoneSubmission;
  phoneSubmission = (async () => {
    const resolvePhone = await waitForCredential('phone');
    const nextState = waitForState(['authorizationStateWaitCode', 'authorizationStateWaitPassword', 'authorizationStateReady']);
    delete credentials.phone;
    resolvePhone(phone);
    await nextState;
    return currentAuthStep();
  })().finally(() => { phoneSubmission = null; });
  return phoneSubmission;
}

// TDLib downloads a single streaming window per file at a time. A new
// downloadFile request with a different offset/limit cancels the in-flight
// parts of the previous window, but every completed part stays in the local
// temp file at its real offset. Browsers differ a lot in how they ask for
// ranges: iOS Safari walks forward from byte 0, while Chrome/Android often
// jump far ahead (e.g. byte 64 MB to reach media data) right after reading the
// moov atom. If we only ever downloaded from offset 0, those far-ahead
// requests had to wait for the whole prefix to arrive first and the video
// looked stuck on "loading". Here the download window follows the furthest
// position a client is actually waiting for.
const fileStreams = new Map();
let fileStreamSeq = 0;

function getFileStream(fileId) {
  const key = String(fileId);
  let stream = fileStreams.get(key);
  if (!stream) {
    stream = { waiters: new Map(), window: null, busy: false, turnSeq: 0, downloaded: [], lastWaiterLeftAt: 0, prefetched: false };
    fileStreams.set(key, stream);
  }
  return stream;
}

// Downloaded byte ranges that are completely on disk, merged and kept small.
function mergeDownloaded(stream, start, end) {
  if (!(end > start)) return;
  const ranges = stream.downloaded || [];
  ranges.push({ start, end });
  ranges.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ start: range.start, end: range.end });
  }
  stream.downloaded = merged.slice(-12);
}

function downloadedEndAt(stream, position) {
  for (const range of stream.downloaded || []) {
    if (position >= range.start && position < range.end) return range.end;
  }
  return -1;
}

// Classifies a local TDLib media block as:
//  - 'ready': file exists and the block contains real (non-zero) data;
//  - 'zero':  file exists and the block is entirely zeros (a stale/sparse hole
//             from a previous TDLib session, which must never reach the player);
//  - 'missing': the temp file has not been created/flushed at this offset yet.
// A freshly started download can report a growing downloaded prefix a few
// hundred milliseconds before TDLib creates the local file, so 'missing' must
// mean "wait", never "delete and restart" (doing that loops forever).
function localBlockState(filePath, offset, length = 4096) {
  if (!filePath) return 'missing';
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const stat = fs.fstatSync(fd);
      if (stat.size <= offset) return 'missing';
      const size = Math.max(1, Math.min(length, 4096, stat.size - offset));
      const buffer = Buffer.alloc(size);
      const read = fs.readSync(fd, buffer, 0, size, offset);
      if (read <= 0) return 'missing';
      for (let i = 0; i < read; i++) if (buffer[i] !== 0) return 'ready';
      return 'zero';
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return 'missing';
  }
}

// Drops a corrupt/stale local TDLib copy (zero-filled holes left over across
// restarts) so the next download window fetches real bytes from Telegram.
async function purgeCorruptLocalFile(tg, fileId, stream, position) {
  console.warn(`Cached media for file ${fileId} was empty/corrupt at offset ${position}; deleting it and downloading again.`);
  stream.downloaded = [];
  stream.window = null;
  stream.prefetched = false;
  stream.localPath = null;
  try {
    await tg.invoke({ _: 'deleteFile', file_id: fileId });
  } catch (error) {
    console.error(`Could not delete corrupt cache for file ${fileId}:`, error?.message || error);
  }
}

// Rate-limited purge: after deleting a corrupt file TDLib needs a moment to
// recreate it and write real bytes. Never delete more than once every few
// seconds for the same file, otherwise a slow download is torn down forever.
async function maybePurgeCorruptLocalFile(tg, fileId, stream, position) {
  const now = Date.now();
  if (now - (stream.lastPurgeAt || 0) < 4000) return false;
  stream.lastPurgeAt = now;
  await purgeCorruptLocalFile(tg, fileId, stream, position);
  return true;
}

async function startDownloadWindow(tg, fileId, win) {
  try {
    await tg.invoke({ _: 'downloadFile', file_id: fileId, priority: win.priority || 32, offset: win.offset, limit: win.limit, synchronous: false });
    console.log(`Download window started for file ${fileId}: offset=${win.offset}, limit=${win.limit}, priority=${win.priority}`);
  } catch (error) {
    if (!/already|in progress|being downloaded/i.test(String(error?.message || error))) {
      console.error('Telegram media download could not start:', error?.message || error);
    }
  }
}

// Asks TDLib how many contiguous bytes after win.offset are already on disk.
// The temp file size must NOT be treated as "downloaded": TDLib extends it
// sparsely when a far-ahead seek window starts at a high offset, and the old
// code served zero-filled bytes for the gap, leaving the player stuck. This is
// the authoritative readiness check. Returns null if the probe failed.
async function probeWindowPrefix(tg, fileId, win, minInterval = 120) {
  const now = Date.now();
  if (now - (win.probedAt || 0) < minInterval && win.readyEnd !== undefined) return win.readyEnd;
  win.probedAt = now;
  try {
    const prefix = await tg.invoke({ _: 'getFileDownloadedPrefixSize', file_id: fileId, offset: win.offset });
    const ready = win.offset + Number(prefix.size || 0);
    win.readyEnd = win.readyEnd === undefined ? ready : Math.max(win.offset, ready);
    return win.readyEnd;
  } catch {
    return win.readyEnd === undefined ? null : win.readyEnd;
  }
}

function pickTargetWaiter(stream) {
  let target = null;
  for (const waiter of stream.waiters.values()) {
    if (!target) { target = waiter; continue; }
    const a = waiter.lastServed || 0;
    const b = target.lastServed || 0;
    if (a < b || (a === b && waiter.position > target.position)) target = waiter;
  }
  return target;
}

// Downloads one bounded chunk (STREAM_CHUNK_BYTES) fully before switching, then
// serves the next chunk to the waiter that has waited longest. This prevents
// two browsers watching the same video (or Chrome's several open range
// requests) from cancelling each other's in-flight chunk, and prevents a
// far-ahead request from starving playback.
async function scheduleFileWindow(tg, fileId, stream) {
  if (stream.busy || !stream.waiters.size) return;
  stream.busy = true;
  try {
    const now = Date.now();
    const win = stream.window;
    if (win) {
      const readyEnd = await probeWindowPrefix(tg, fileId, win);
      const windowEnd = win.offset + win.limit;
      const complete = readyEnd !== null && readyEnd >= windowEnd;
      if (complete) mergeDownloaded(stream, win.offset, windowEnd);
      let waiterInside = false;
      for (const waiter of stream.waiters.values()) {
        if (waiter.position >= win.offset && waiter.position < windowEnd) { waiterInside = true; break; }
      }
      if (waiterInside && !complete) {
        if ((win.priority || 32) < 32) {
          // Raise a low-priority background prefetch to playback priority.
          win.priority = 32;
          win.at = now;
          await startDownloadWindow(tg, fileId, win);
        } else if (now >= (win.nextCheckAt || 0)) {
          // Make sure TDLib did not stop downloading this chunk.
          win.nextCheckAt = now + 3000;
          try {
            const state = await tg.invoke({ _: 'getFile', file_id: fileId });
            if (state.local?.is_downloading_completed) {
              mergeDownloaded(stream, win.offset, windowEnd);
              win.readyEnd = Math.max(win.readyEnd || 0, windowEnd);
            } else if (!state.local?.is_downloading_active) {
              win.at = Date.now();
              await startDownloadWindow(tg, fileId, win);
            }
          } catch { /* retry on next tick */ }
        }
        return;
      }
      if (waiterInside && complete) return;
    }
    const target = pickTargetWaiter(stream);
    if (!target) return;
    const remaining = Math.max(1, target.end - target.position + 1);
    const limit = Math.min(remaining, STREAM_CHUNK_BYTES);
    const next = { offset: target.position, limit, priority: 32, at: now, probedAt: 0, readyEnd: undefined, nextCheckAt: now + 3000 };
    stream.window = next;
    target.lastServed = ++stream.turnSeq;
    await startDownloadWindow(tg, fileId, next);
  } finally {
    stream.busy = false;
  }
}

function normalizeVideoMimeType(media) {
  const declared = String(media?.mime_type || '').trim().toLowerCase();
  const name = String(media?.file_name || '').toLowerCase();
  // Filename is more reliable for MP4 playback than Telegram metadata.
  if (name.endsWith('.mp4') || name.endsWith('.m4v')) return 'video/mp4';
  if (declared.startsWith('video/') && declared !== 'video/octet-stream') return declared;
  if (name.endsWith('.webm')) return 'video/webm';
  if (name.endsWith('.mov')) return 'video/quicktime';
  if (name.endsWith('.mkv')) return 'video/x-matroska';
  if (name.endsWith('.avi')) return 'video/x-msvideo';
  return 'video/mp4';
}

// Video metadata (Telegram file id, size, MIME type, permission) cached in
// memory after the library listing / prefetch reads it. Without this every
// range request had to call getChat + getMessage first, which queued behind
// TDLib's download work and delayed playback start by seconds while another
// video was streaming.
const videoMetaCache = new Map();
const VIDEO_META_TTL_MS = 10 * 60 * 1000;

function rememberVideoMeta(chatId, messageId, meta) {
  const key = `${chatId}:${messageId}`;
  videoMetaCache.delete(key);
  videoMetaCache.set(key, { ...meta, at: Date.now() });
  while (videoMetaCache.size > 200) videoMetaCache.delete(videoMetaCache.keys().next().value);
}

function getVideoMeta(chatId, messageId) {
  const key = `${chatId}:${messageId}`;
  const meta = videoMetaCache.get(key);
  if (!meta) return null;
  if (Date.now() - meta.at > VIDEO_META_TTL_MS) {
    videoMetaCache.delete(key);
    return null;
  }
  return meta;
}

function rememberVideoFromMessage(chatId, chat, message) {
  const content = message?.content;
  if (!content || !['messageVideo', 'messageDocument'].includes(content._)) return null;
  const video = content._ === 'messageVideo' ? content.video : content.document;
  const file = content._ === 'messageVideo' ? video?.video : video?.document;
  const declaredMime = video?.mime_type || '';
  if (!file?.id || (content._ === 'messageDocument' && !declaredMime.startsWith('video/') && !/\.(mp4|m4v|webm|mov|mkv|avi)$/i.test(video?.file_name || ''))) return null;
  const allowedChat = ['chatTypeSupergroup', 'chatTypeBasicGroup'].includes(chat?.type?._);
  const restricted = Boolean(chat?.has_protected_content || message.can_be_saved === false);
  const meta = allowedChat && !restricted
    ? { status: 0, error: '', fileId: file.id, size: Number(file.size || file.expected_size || 0), mimeType: normalizeVideoMimeType(video) }
    : { status: allowedChat ? 403 : 400, error: allowedChat ? 'This channel does not allow video playback here.' : 'Choose a Telegram channel or group.' };
  rememberVideoMeta(chatId, message.id, meta);
  return meta;
}

async function streamTelegramFile(req, res, tg, file, mimeType) {
  const totalSize = Number(file.size || file.expected_size || 0);
  if (!file.id || !totalSize) return json(res, 502, { error: 'Telegram did not provide the media file size.' });
  const rangeHeader = req.headers.range;
  let start = 0;
  let requestedEnd = totalSize - 1;
  if (rangeHeader) {
    // Safari may request multiple ranges at once; serve the first one.
    const match = String(rangeHeader).split(',')[0].trim().match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) {
      res.writeHead(416, { 'content-range': `bytes */${totalSize}` });
      return res.end();
    }
    if (!match[1]) start = Math.max(0, totalSize - Number(match[2]));
    else {
      start = Number(match[1]);
      if (match[2]) requestedEnd = Number(match[2]);
    }
  }
  if (start >= totalSize || requestedEnd < start) {
    res.writeHead(416, { 'content-range': `bytes */${totalSize}` });
    return res.end();
  }
  // Return only a bounded progressive window. The browser will request the next
  // window naturally; this prevents a single open-ended range from keeping the
  // whole video response and TDLib download alive.
  const requestedSpan = requestedEnd - start + 1;
  const end = Math.min(start + Math.min(requestedSpan, HTTP_RANGE_BYTES) - 1, totalSize - 1);
  const partial = true;
  const baseHeaders = {
    'content-type': mimeType,
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'content-length': end - start + 1,
    'cache-control': 'private, max-age=0',
    'content-disposition': 'inline',
    ...(partial ? { 'content-range': `bytes ${start}-${end}/${totalSize}` } : {}),
  };
  // iOS Safari sends a HEAD/metadata probe before playing; answer headers only.
  if (req.method === 'HEAD') {
    res.writeHead(206, baseHeaders);
    return res.end();
  }

  const fileId = file.id;
  const stream = getFileStream(fileId);
  const reqId = ++fileStreamSeq;
  const waiter = { position: start, end, lastServed: 0 };
  stream.waiters.set(reqId, waiter);
  stream.lastWaiterLeftAt = 0;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (stream.waiters.delete(reqId) && stream.waiters.size === 0) stream.lastWaiterLeftAt = Date.now();
  };
  res.on('close', release);

  let position = start;
  let zeroSince = 0;
  let lastProgressAt = Date.now();
  let localPath = stream.localPath || null;
  let fileCompleted = false;
  // A prefetched head already gave us the temp path: skip the first blocking
  // getFile round trip so the first bytes come straight from disk.
  let lastGetFileAt = localPath ? Date.now() : 0;
  try {
    // Send headers immediately. TDLib may take a moment to create the local
    // file, but the browser should start loading without waiting for a full
    // preflight or the whole download.
    res.writeHead(partial ? 206 : 200, baseHeaders);
    while (position <= end && !res.destroyed && !res.writableEnded) {
      const now = Date.now();
      // getFile is only needed to learn the temp path / completion state; it
      // can stall behind other TDLib work, so do not block streaming on it
      // while bytes are already available on disk.
      if (now - lastGetFileAt > 3000) {
        lastGetFileAt = now;
        try {
          const current = await tg.invoke({ _: 'getFile', file_id: fileId });
          if (current.local?.path) { localPath = current.local.path; stream.localPath = localPath; }
          if (current.local?.is_downloading_completed) fileCompleted = true;
          if (fileCompleted) mergeDownloaded(stream, 0, totalSize);
        } catch { /* transient while TDLib switches windows */ }
      }
      let availableEnd = -1;
      if (fileCompleted) availableEnd = end;
      if (availableEnd < position) {
        const doneEnd = downloadedEndAt(stream, position);
        if (doneEnd > position) availableEnd = Math.min(end, doneEnd - 1);
      }
      if (availableEnd < position) {
        const win = stream.window;
        if (win && position >= win.offset && position < win.offset + win.limit) {
          const readyEnd = await probeWindowPrefix(tg, fileId, win, 100);
          if (readyEnd !== null) {
            if (readyEnd >= win.offset + win.limit) mergeDownloaded(stream, win.offset, win.offset + win.limit);
            if (readyEnd > position) availableEnd = Math.min(end, readyEnd - 1);
          }
          if ((win.priority || 32) < 32 && (readyEnd === null || readyEnd < win.offset + win.limit)) {
            // Background prefetch is being played now: give it full priority.
            win.priority = 32;
            win.at = now;
            await startDownloadWindow(tg, fileId, win);
          }
        }
      }
      if (availableEnd < position && localPath && localBlockState(localPath, position) === 'ready') {
        // The bytes are already on disk (prefetched head or a previously
        // completed window): serve them immediately without waiting for a
        // TDLib prefix probe. The per-chunk readiness check below stops at any
        // not-yet-written region.
        availableEnd = Math.min(end, position + 1024 * 1024 - 1);
      }
      if (availableEnd >= position) {
        const chunkEnd = Math.min(availableEnd, position + 1024 * 1024 - 1);
        // Never forward a zero-filled hole or a not-yet-created temp file to
        // the player: TDLib can claim bytes are downloaded slightly before the
        // local file is written. 'missing' waits; only a real all-zero block at
        // the start of the chunk triggers the (rate-limited) repair.
        const startState = localBlockState(localPath, position);
        const endState = startState === 'zero' ? 'zero' : localBlockState(localPath, Math.max(position, chunkEnd - 4095));
        if (startState === 'zero') {
          // TDLib's downloaded-prefix counter can run slightly ahead of the
          // actual disk write, so a freshly counted block may still read as
          // zeros for a few milliseconds. Only treat it as corrupt if it stays
          // all-zero for over a second.
          if (!zeroSince) zeroSince = Date.now();
          if (Date.now() - zeroSince < 1500) {
            await new Promise(resolve => setTimeout(resolve, 100));
            continue;
          }
          zeroSince = 0;
          if (await maybePurgeCorruptLocalFile(tg, fileId, stream, position)) {
            localPath = null;
            fileCompleted = false;
            lastGetFileAt = 0;
            lastProgressAt = Date.now();
          }
          await new Promise(resolve => setTimeout(resolve, 150));
          continue;
        }
        zeroSince = 0;
        if (startState === 'ready' && endState === 'ready') {
          await new Promise((resolve, reject) => {
            const chunk = fs.createReadStream(localPath, { start: position, end: chunkEnd });
            let settled = false;
            const done = error => {
              if (settled) return;
              settled = true;
              res.off('close', onClose);
              res.off('error', onError);
              if (error) { chunk.destroy(); reject(error); } else resolve();
            };
            const onClose = () => { chunk.destroy(); done(); };
            const onError = error => done(error);
            chunk.on('error', onError);
            chunk.on('end', () => done());
            res.on('close', onClose);
            res.on('error', onError);
            chunk.pipe(res, { end: false });
          });
          position = chunkEnd + 1;
          waiter.position = position;
          lastProgressAt = Date.now();
          continue;
        }
        // Temp file not created/flushed yet even though TDLib counted the
        // bytes: fall through and wait for the active download instead of
        // deleting it.
        lastGetFileAt = 0;
        availableEnd = position - 1;
      }
      {
        waiter.position = position;
        await scheduleFileWindow(tg, fileId, stream);
        if (Date.now() - lastProgressAt > 60_000) {
          throw new Error('Timed out waiting for Telegram media bytes.');
        }
        await new Promise(resolve => setTimeout(resolve, 60));
      }
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch (error) {
    console.error('Media streaming failed:', error?.message || error);
    if (!res.writableEnded) res.destroy(error);
  } finally {
    release();
  }
}

let warmInProgress = false;

function scheduleWarmCourseVideos(delay = 1000) {
  if (!PREFETCH_BYTES || warmTimer || warmInProgress) return;
  warmTimer = setTimeout(() => {
    warmTimer = null;
    warmCourseVideos().catch(error => console.error('Video prefetch skipped:', error?.message || error));
  }, delay);
  warmTimer.unref?.();
}

// Reads the leading MP4 box headers and returns the byte offset where the
// `moov` index ends (ftyp + moov). Returns null if the file is not a plain
// MP4 or the header cannot be read yet.
function parseMp4HeadEnd(localPath) {
  try {
    const fd = fs.openSync(localPath, 'r');
    try {
      const header = Buffer.alloc(16);
      let offset = 0;
      for (let i = 0; i < 8; i++) {
        const read = fs.readSync(fd, header, 0, 16, offset);
        if (read < 8) return null;
        let size = header.readUInt32BE(0);
        const type = header.toString('latin1', 4, 8);
        let headerSize = 8;
        if (size === 1) {
          if (read < 16) return null;
          const big = header.readBigUInt64BE(8);
          if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
          size = Number(big);
          headerSize = 16;
        } else if (size === 0) {
          return null;
        }
        if (size < headerSize) return null;
        offset += size;
        if (type === 'moov') return offset;
        if (offset > 512 * 1024 * 1024) return null;
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch { /* not created/readable yet */ }
  return null;
}

// Pre-downloads just the startup part of one video at low priority: the whole
// `moov` index (6-16 MB for these multi-hour lectures) plus a little media
// data. The browser can then start playing the instant a student presses play.
async function prefetchVideoHead(tg, file) {
  const size = Number(file?.size || file?.expected_size || 0);
  if (!file?.id || !size || !PREFETCH_BYTES) return 0;
  const stream = getFileStream(file.id);
  if (stream.waiters.size || stream.window) return 0;
  let state = await tg.invoke({ _: 'getFile', file_id: file.id });
  let localPath = state.local?.path || null;
  if (localPath) stream.localPath = localPath;
  let completed = Boolean(state.local?.is_downloading_completed);
  let prefix = 0;
  try {
    const probe = await tg.invoke({ _: 'getFileDownloadedPrefixSize', file_id: file.id, offset: 0 });
    prefix = Number(probe.size || 0);
  } catch { /* assume nothing downloaded */ }
  // Never trust cached "downloaded" state whose bytes are actually zeros: a
  // stale TDLib temp file left over from a previous run can be sparse/empty.
  // If the file simply does not exist yet, do not delete anything; just treat
  // the reported prefix as not downloaded yet.
  const cachedState = (prefix > 0 || completed) ? localBlockState(localPath, 0, 4096) : 'missing';
  if (cachedState === 'zero') {
    await purgeCorruptLocalFile(tg, file.id, stream, 0);
    localPath = null;
    completed = false;
    prefix = 0;
    state = null;
  } else if (cachedState === 'missing') {
    completed = false;
    prefix = 0;
  }
  if (completed) {
    mergeDownloaded(stream, 0, size);
    stream.prefetched = true;
    return 0;
  }
  // Grab a small probe window first so the MP4 box headers can be parsed.
  if (prefix < 64) {
    const probeLimit = Math.min(size, PREFETCH_PROBE_BYTES);
    await tg.invoke({ _: 'downloadFile', file_id: file.id, priority: PREFETCH_PRIORITY, offset: 0, limit: probeLimit, synchronous: false });
    const deadline = Date.now() + 15_000;
    while (prefix < 64 && Date.now() < deadline && authState === 'authorizationStateReady' && !stream.waiters.size && !stream.window) {
      await new Promise(resolve => setTimeout(resolve, 150));
      try {
        const current = await tg.invoke({ _: 'getFile', file_id: file.id });
        if (current.local?.path) { state = current; localPath = current.local.path; stream.localPath = localPath; }
        const next = await tg.invoke({ _: 'getFileDownloadedPrefixSize', file_id: file.id, offset: 0 });
        prefix = Number(next.size || 0);
        if (current.local?.is_downloading_completed) break;
      } catch { /* transient */ }
    }
  }
  if (stream.waiters.size || stream.window) return 0;
  state = state || await tg.invoke({ _: 'getFile', file_id: file.id });
  localPath = state.local?.path || localPath;
  if (localPath) stream.localPath = localPath;
  completed = Boolean(state.local?.is_downloading_completed);
  const probedState = (prefix > 0 || completed) ? localBlockState(localPath, 0, 4096) : 'missing';
  if (probedState === 'zero') {
    await purgeCorruptLocalFile(tg, file.id, stream, 0);
    localPath = null;
    completed = false;
    prefix = 0;
  } else if (probedState === 'missing') {
    completed = false;
    prefix = 0;
  }
  if (completed) {
    mergeDownloaded(stream, 0, size);
    stream.prefetched = true;
    return 0;
  }
  const headEnd = localPath && prefix >= 64 ? parseMp4HeadEnd(localPath) : null;
  let target = headEnd && headEnd > 0 ? headEnd + PREFETCH_EXTRA_BYTES : PREFETCH_BYTES;
  target = Math.min(size, Math.min(target, MAX_PREFETCH_BYTES));
  if (prefix >= target) {
    mergeDownloaded(stream, 0, target);
    stream.prefetched = true;
    return 0;
  }
  await tg.invoke({ _: 'downloadFile', file_id: file.id, priority: PREFETCH_PRIORITY, offset: 0, limit: target, synchronous: false });
  // Register the window so an incoming playback request reuses these
  // already-downloading first bytes and raises them to playback priority.
  stream.window = { offset: 0, limit: target, priority: PREFETCH_PRIORITY, at: Date.now(), probedAt: 0, readyEnd: prefix, nextCheckAt: Date.now() + 3000 };
  stream.prefetched = true;
  return target;
}

// Downloads the head of every course video in the background at low priority,
// so the MP4 index (moov atom) is already on disk when a student presses play.
// Files that someone is actively streaming (or has already prefetched) are
// left alone so background work can never interrupt playback.
async function warmCourseVideos() {
  if (warmInProgress || !PREFETCH_BYTES || authState !== 'authorizationStateReady') return;
  warmInProgress = true;
  try {
    const tg = await getClient();
    if (authState !== 'authorizationStateReady') return;
    const chatId = -1005955747212;
    let courseChat = null;
    try { courseChat = await getCourseChat(tg); } catch { /* cache will be filled by /api/media */ }
    const messages = [];
    for (const filter of ['searchMessagesFilterVideo', 'searchMessagesFilterDocument']) {
      try {
        const found = await tg.invoke({ _: 'searchChatMessages', chat_id: chatId, topic_id: null, query: '', sender_id: null, from_message_id: 0, offset: 0, limit: 100, filter: { _: filter } });
        messages.push(...(found.messages || []));
      } catch (error) {
        if (filter === 'searchMessagesFilterVideo') throw error;
      }
    }
    const seen = new Set();
    let queued = 0;
    let queuedBytes = 0;
    for (const message of messages) {
      const content = message.content;
      if (!content || !['messageVideo', 'messageDocument'].includes(content._)) continue;
      const media = content._ === 'messageVideo' ? content.video : content.document;
      const file = content._ === 'messageVideo' ? media?.video : media?.document;
      const size = Number(file?.size || file?.expected_size || 0);
      if (!file?.id || !size || seen.has(String(file.id))) continue;
      if (content._ === 'messageDocument' && !(media.mime_type || '').startsWith('video/') && !/\.(mp4|m4v|webm|mov|mkv|avi)$/i.test(media.file_name || '')) continue;
      seen.add(String(file.id));
      if (courseChat) rememberVideoFromMessage(chatId, courseChat, message);
      try {
        const want = await prefetchVideoHead(tg, file);
        if (want) { queued++; queuedBytes += want; }
      } catch (error) {
        console.error(`Video prefetch for msg=${message.id} skipped:`, error?.message || error);
      }
    }
    if (queued) console.log(`Video head prefetch queued for ${queued} cold video(s), ${Math.round(queuedBytes / (1024 * 1024))} MB total (MP4 index + startup data)`);
  } finally {
    warmInProgress = false;
  }
}

let mediaCleanupTimer = null;
// Reclaims TDLib temp storage for videos nobody is watching anymore, then
// re-prefetches their small startup head so the next play stays instant while
// the free Render disk does not fill up.
async function cleanupIdleMedia() {
  if (authState !== 'authorizationStateReady') return;
  const now = Date.now();
  for (const [key, stream] of [...fileStreams]) {
    if (stream.waiters.size || !stream.lastWaiterLeftAt) continue;
    if (now - stream.lastWaiterLeftAt < MEDIA_IDLE_DELETE_MS) continue;
    if (stream.busy) continue;
    const idleSeconds = Math.round((now - stream.lastWaiterLeftAt) / 1000);
    stream.lastWaiterLeftAt = 0;
    try {
      const tg = await getClient();
      await tg.invoke({ _: 'deleteFile', file_id: Number(key) });
      console.log(`Released cached video ${key} after ${idleSeconds}s idle.`);
    } catch (error) {
      console.error(`Could not release cached video ${key}:`, error?.message || error);
    }
    fileStreams.delete(key);
    scheduleWarmCourseVideos(2500);
  }
}

function startMediaCleanupTimer() {
  if (mediaCleanupTimer) return;
  mediaCleanupTimer = setInterval(() => {
    cleanupIdleMedia().catch(error => console.error('Media cleanup failed:', error?.message || error));
  }, 30_000);
  mediaCleanupTimer.unref?.();
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function cgauthConfig() {
  const { CGAUTH_API_KEY: apiKey, CGAUTH_API_SECRET: apiSecret, CGAUTH_SSL_KEY: sslKey, CGAUTH_APP_NAME: appName } = process.env;
  if (!apiKey || !apiSecret || !sslKey || !appName) {
    const error = new Error('CGAuth is not configured. Add its API key, API secret, SSL key, and exact application name in Render Environment.');
    error.statusCode = 503;
    throw error;
  }
  return { apiKey, apiSecret, sslKey: sslKey.toLowerCase(), appName, appVersion: process.env.CGAUTH_APP_VERSION || '1.0.0' };
}

function encryptCgauthPayload(parameters, secret) {
  const key = crypto.createHash('sha256').update(secret, 'utf8').digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(parameters), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString('base64');
}

function decryptCgauthPayload(encoded, secret) {
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 32 || bytes.length % 16 !== 0) throw new Error('CGAuth returned an invalid encrypted response.');
  const key = crypto.createHash('sha256').update(secret, 'utf8').digest();
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, bytes.subarray(0, 16));
  return Buffer.concat([decipher.update(bytes.subarray(16)), decipher.final()]).toString('utf8');
}

function postCgauth(body, config) {
  const endpoint = new URL('https://cgauth.com/api/v1/');
  const encoded = new URLSearchParams({ api_key: config.apiKey, payload: body }).toString();
  return new Promise((resolve, reject) => {
    const request = https.request(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': Buffer.byteLength(encoded),
        accept: 'application/json',
        'accept-encoding': 'identity',
        'user-agent': 'FMGE/1.0',
      },
      timeout: 15_000,
      checkServerIdentity(host, cert) {
        const certificateError = tls.checkServerIdentity(host, cert);
        if (certificateError) return certificateError;
        const fingerprint = crypto.createHash('sha256').update(cert.raw).digest('hex');
        return fingerprint === config.sslKey ? undefined : new Error('CGAuth SSL certificate does not match the configured SSL key. Update CGAUTH_SSL_KEY from the current CGAuth panel.');
      },
    }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1_000_000) request.destroy(new Error('CGAuth response was too large.'));
        else chunks.push(chunk);
      });
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data;
        try {
          data = JSON.parse(text);
        } catch {
          const preview = text.replace(/\s+/g, ' ').trim().slice(0, 240);
          console.error(`CGAuth non-JSON response: HTTP ${response.statusCode}, content-type=${response.headers['content-type'] || 'none'}, body=${preview || '(empty)'}`);
          return reject(new Error(`CGAuth returned an invalid response (HTTP ${response.statusCode}). Check the Render logs for details.`));
        }
        if (response.statusCode < 200 || response.statusCode >= 300) {
          const detail = String(data.error || data.code || data.message || '').trim();
          return reject(new Error(detail ? `CGAuth HTTP ${response.statusCode}: ${detail}` : `CGAuth service returned HTTP ${response.statusCode}.`));
        }
        resolve(data);
      });
    });
    request.on('timeout', () => request.destroy(new Error('CGAuth request timed out.')));
    request.on('error', reject);
    request.end(encoded);
  });
}

function safeCgauthError(code) {
  const messages = {
    RATE_LIMIT_EXCEEDED: 'Too many license attempts. Wait a few minutes and try again.',
    INVALID_API_KEY: 'CGAuth API key is invalid. Check the Render environment settings.',
    DECRYPT_FAILED: 'CGAuth rejected the encrypted request. Check the server credentials.',
    INVALID_CREDENTIALS: 'CGAuth rejected the server credentials.',
    INVALID_LICENSE: 'That license key is invalid.',
    INVALID_USER: 'That CGAuth user was not found.',
    INVALID_PASSWORD: 'The password is incorrect.',
    HWID_MISMATCH: 'This license is already bound to another browser.',
    LICENSE_EXPIRED: 'This license has expired.',
    REPLAY_ATTACK_DETECTED: 'CGAuth rejected a repeated request. Try again.',
    BANNED: 'This browser or network is blocked by CGAuth.',
  };
  return messages[String(code || '').toUpperCase()] || 'CGAuth could not verify this license. Check the key and try again.';
}

async function verifyCgauthLicense(licenseKey, hwid) {
  const config = cgauthConfig();
  const requestId = crypto.createHash('sha256').update(`${Date.now()}${crypto.randomBytes(16).toString('hex')}`).digest('hex');
  const payload = {
    api_secret: config.apiSecret,
    type: 'license',
    key: licenseKey,
    hwid,
    request_id: requestId,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const response = await postCgauth(encryptCgauthPayload(payload, config.apiSecret), config);
  if (!response.data || !response.hmac || !Number.isFinite(Number(response.timestamp))) {
    const code = String(response.error || response.code || '').trim();
    const message = String(response.message || '').trim();
    if (code) throw new Error(safeCgauthError(code));
    if (message) throw new Error(`CGAuth rejected the request: ${message}`);
    throw new Error(`CGAuth returned an incomplete response (fields: ${Object.keys(response).join(', ') || 'none'}).`);
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(response.timestamp)) > 120) throw new Error('CGAuth response expired. Try again.');
  const expected = crypto.createHmac('sha256', config.apiSecret).update(`${response.data}${requestId}`, 'utf8').digest();
  let received;
  try { received = Buffer.from(String(response.hmac), 'hex'); } catch { throw new Error('CGAuth response signature is invalid.'); }
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) throw new Error('CGAuth response signature is invalid.');
  let result;
  try { result = JSON.parse(decryptCgauthPayload(String(response.data), config.apiSecret)); } catch { throw new Error('CGAuth response could not be decrypted.'); }
  if (result.request_id && result.request_id !== requestId) throw new Error('CGAuth response request ID does not match.');
  if (!result.success) throw new Error(safeCgauthError(result.error || result.code));
  const data = result.data || {};
  if (String(data.status || '').toLowerCase() !== 'active') throw new Error(safeCgauthError(String(data.status || 'INVALID_LICENSE')));
  if (String(data.app_name || '').toLowerCase() !== config.appName.toLowerCase()) throw new Error('This license is not for the configured FMGE application.');
  // Version check bypassed – any app_version is accepted.
  if (data.hwid && String(data.hwid).toLowerCase() !== hwid.toLowerCase()) {
    throw new Error('The license is bound to a different browser.');
  }
  const expiry = data.expiry_date ? Date.parse(String(data.expiry_date).replace(' ', 'T') + (/[zZ]|[+-]\d\d:\d\d$/.test(String(data.expiry_date)) ? '' : 'Z')) : 0;
  if (expiry && expiry <= Date.now()) throw new Error('This license has expired.');
  return { identifier: String(data.identifier || licenseKey), expiry: expiry || 0, appName: config.appName, appVersion: config.appVersion, hwid };
}

function sessionSigningKey() {
  const config = cgauthConfig();
  return crypto.createHash('sha256').update(`${config.apiSecret}|${config.appName}|FMGE_WEB_SESSION`, 'utf8').digest();
}

function readLicenseSession(req) {
  if (LICENSE_AUTH_DISABLED) {
    const nowSeconds = Math.floor(Date.now() / 1000);
    return { identifier: 'license-auth-disabled', app: 'FMGE', boot: BOOT_ID, iat: nowSeconds, exp: nowSeconds + 86400 };
  }
  const cookieHeader = req.headers.cookie || '';
  const token = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(`${LICENSE_COOKIE}=`))?.slice(LICENSE_COOKIE.length + 1);
  if (!token) return null;
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra) return null;
  let expected;
  try { expected = crypto.createHmac('sha256', sessionSigningKey()).update(encoded).digest(); } catch { return null; }
  let supplied;
  try { supplied = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const session = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (!session.exp || session.exp <= nowSeconds || session.app !== process.env.CGAUTH_APP_NAME) return null;
    if (session.licenseExpiry && session.licenseExpiry <= nowSeconds) return null;
    if (REQUIRE_LICENSE_RELOGIN && session.boot !== BOOT_ID) return null;
    return session;
  } catch { return null; }
}

function licenseCookieFlags(req) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || process.env.NODE_ENV === 'production';
  // SameSite=None (with Secure) lets an allowed cross-origin frontend such as
  // the EdgeOne deployment send the license cookie; plain HTTP localhost uses Lax.
  return secure ? 'HttpOnly; SameSite=None; Secure; Path=/' : 'HttpOnly; SameSite=Lax; Path=/';
}

function setLicenseCookie(req, res, session) {
  const encoded = Buffer.from(JSON.stringify(session)).toString('base64url');
  const signature = crypto.createHmac('sha256', sessionSigningKey()).update(encoded).digest('base64url');
  res.setHeader('set-cookie', `${LICENSE_COOKIE}=${encoded}.${signature}; ${licenseCookieFlags(req)}; Max-Age=${Math.max(0, session.exp - Math.floor(Date.now() / 1000))}`);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      reject(error);
      // Drain the rest without buffering it so the request cannot grow memory.
      req.resume();
    };
    // 30‑second timeout for the whole request
    const timeoutId = setTimeout(() => {
      fail(new Error('Request timed out.'));
    }, 30_000);
    req.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > 16_384) return fail(new Error('Request is too large.'));
      body += chunk;
    });
    req.on('end', () => {
      clearTimeout(timeoutId);
      if (settled) return;
      settled = true;
      try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('Invalid request.')); }
    });
    req.on('error', fail);
  });
}

// In-memory fallback so license attempts are still rate limited when Render
// Key Value is temporarily unavailable.
function localLicenseAttempts(clientIp) {
  const now = Date.now();
  if (licenseAttempts.size > 2000) {
    for (const [key, entry] of licenseAttempts) if (entry.resetAt <= now) licenseAttempts.delete(key);
  }
  let entry = licenseAttempts.get(clientIp);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + 600_000 };
    licenseAttempts.set(clientIp, entry);
  }
  entry.count += 1;
  return entry.count;
}

function safeError(error) {
  const message = String(error?.message || error || 'Telegram request failed.');
  if (/CHAT_NOT_FOUND|chat not found/i.test(message)) return 'This Telegram account cannot find the FMGE course group. Sign in to an account that has joined it, then refresh the library.';
  if (/API_ID_INVALID|API_HASH_INVALID/i.test(message)) return 'Render has an invalid Telegram API ID or API hash. Check the private environment variables and redeploy.';
  if (/PHONE_NUMBER_INVALID/i.test(message)) return 'Telegram says this phone number is invalid.';
  if (/PHONE_NUMBER_FLOOD|FLOOD_WAIT/i.test(message)) return 'Telegram is temporarily limiting sign-in attempts. Try again later.';
  if (/PHONE_CODE_INVALID/i.test(message)) return 'That login code is incorrect. Check Telegram and try again.';
  if (/PHONE_CODE_EXPIRED/i.test(message)) return 'That login code expired. Request a new code.';
  if (/PASSWORD_HASH_INVALID/i.test(message)) return 'That two-step verification password is incorrect.';
  return 'Telegram could not complete that request. Check the details and try again.';
}

async function getCourseChat(tg) {
  const targetId = -1005955747212;
  try {
    return await tg.invoke({ _: 'getChat', chat_id: targetId });
  } catch (initialError) {
    if (!/CHAT_NOT_FOUND|chat not found/i.test(String(initialError?.message || initialError))) throw initialError;
  }

  const chatLists = await Promise.all([
    tg.invoke({ _: 'getChats', chat_list: { _: 'chatListMain' }, limit: 100 }).catch(() => ({ chat_ids: [] })),
    tg.invoke({ _: 'getChats', chat_list: { _: 'chatListArchive' }, limit: 100 }).catch(() => ({ chat_ids: [] })),
  ]);
  const knownIds = new Set(chatLists.flatMap(result => result.chat_ids || []).map(Number));
  if (knownIds.has(targetId)) return tg.invoke({ _: 'getChat', chat_id: targetId });

  const inviteLinks = String(process.env.TELEGRAM_EXTRA_CHAT_INVITE_LINKS || '').split(/[;,]/).map(link => link.trim()).filter(Boolean);
  for (const inviteLink of inviteLinks) {
    try {
      const info = await tg.invoke({ _: 'checkChatInviteLink', invite_link: inviteLink });
      if (Number(info.chat_id) === targetId) return tg.invoke({ _: 'getChat', chat_id: targetId });
    } catch (error) {
      console.error('Could not resolve the configured course invite:', error?.message || error);
    }
  }
  throw new Error('The FMGE course group is not available in this Telegram session. Confirm that this account has joined the group; if needed, configure TELEGRAM_EXTRA_CHAT_INVITE_LINKS in Render.');
}

// Persists the TDLib database to Render Key Value + Postgres. TDLib is closed
// gracefully first so SQLite has flushed its WAL and the snapshot is consistent;
// the next getClient() reopens it from the same directory.
function snapshotSession(reason) {
  if (snapshotTask) return snapshotTask;
  if (shutdownStarted && reason !== 'shutdown') return Promise.resolve(null);
  if (!client) return Promise.resolve(null);
  const mediaQuiet = Date.now() - lastMediaActivityAt > 120_000;
  // Do not close TDLib while a background prefetch is still running.
  const backgroundBusy = warmInProgress || Boolean(warmTimer);
  if (reason !== 'shutdown' && !shutdownStarted && (activeRequests > 0 || !mediaQuiet || backgroundBusy)) {
    pendingSnapshot = true;
    // Do not close TDLib while a lesson is playing or streaming; retry after
    // the player has been idle for two minutes.
    if (!snapshotRetryTimer) {
      const waitMs = (activeRequests > 0 || backgroundBusy) ? 5000 : Math.max(5000, 120_000 - (Date.now() - lastMediaActivityAt) + 1000);
      snapshotRetryTimer = setTimeout(() => {
        snapshotRetryTimer = null;
        if (!shutdownStarted && pendingSnapshot) snapshotSession('retry').catch(() => {});
      }, waitMs);
      snapshotRetryTimer.unref?.();
    }
    return Promise.resolve(null);
  }
  pendingSnapshot = false;
  clearTimeout(snapshotRetryTimer);
  snapshotRetryTimer = null;
  const tg = client;
  snapshotTask = (async () => {
    try {
      await Promise.race([
        tg.close(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('TDLib close timed out')), 8000).unref?.()),
      ]);
    } catch (error) {
      console.error(`[persist] TDLib close before snapshot failed (${reason}):`, error?.message || error);
    }
    if (client === tg) client = null;
    await new Promise(resolve => setTimeout(resolve, 250));
    const result = await persist.saveSnapshot(databaseDir);
    lastSnapshotAt = Date.now();
    return result;
  })()
    .catch(error => { console.error(`[persist] Snapshot failed (${reason}):`, error?.message || error); return null; })
    .finally(() => {
      snapshotTask = null;
      if (!shutdownStarted) {
        reopeningClient = true;
        setTimeout(() => { getClient().catch(error => { reopeningClient = false; console.error('Could not reopen TDLib after snapshot:', error?.message || error); }); }, 0).unref?.();
      }
    });
  return snapshotTask;
}

function scheduleSnapshot(reason, delay = 0) {
  if (shutdownStarted) return;
  clearTimeout(snapshotTimer);
  snapshotTimer = setTimeout(() => { snapshotSession(reason).catch(() => {}); }, delay);
  snapshotTimer.unref?.();
}

let clientInit = null;
let tdlConfigured = false;
let reopeningClient = false;

async function getClient() {
  await restorePromise;
  if (snapshotTask) await snapshotTask.catch(() => {});
  if (client) return client;
  if (clientInit) return clientInit;
  clientInit = createClient().finally(() => { clientInit = null; });
  return clientInit;
}

// Registers TDLib's credential callbacks. client.login() settles once the
// account reaches Ready, so it must be called again after a fresh logOut.
function startTelegramLogin() {
  if (!client) return;
  client.login({
    getPhoneNumber: () => askFor('phone', 'authorizationStateWaitPhoneNumber'),
    getAuthCode: retry => {
      if (retry) failPendingPrompt('code');
      return askFor('code', 'authorizationStateWaitCode');
    },
    getPassword: (hint, retry) => {
      if (presetPassword) {
        if (retry) {
          // Never resubmit a wrong configured password in a loop; stop the
          // login attempt and let the user retry with a fresh OTP later.
          failPendingPrompt('password');
          return Promise.reject(new Error(invalidPromptMessage('password')));
        }
        return Promise.resolve(presetPassword);
      }
      if (retry) failPendingPrompt('password');
      return askFor('password', 'authorizationStateWaitPassword');
    },
    getName: async () => ({ firstName: 'Telegram User' }),
  }).catch(() => {});
}

async function createClient() {
  const apiId = Number(resolveTelegramApiId());
  const apiHash = resolveTelegramApiHash();
  if (!hasTelegramApiCredentials()) {
    const error = new Error('Add TELEGRAM_API_ID and TELEGRAM_API_HASH to telegram-web/.env to enable Telegram sign-in.');
    error.statusCode = 503;
    throw error;
  }
  fs.mkdirSync(dataDir, { recursive: true });
  if (OTP_ONLY_LOGIN && !freshDatabasePrepared && !otpRequestedThisBoot) {
    // Discard any local/restored TDLib session so Telegram starts at the phone
    // step and sends a fresh OTP instead of resuming a logged-in session.
    try { fs.rmSync(databaseDir, { recursive: true, force: true }); } catch { /* ignore */ }
    // Cached media belonged to the discarded database and would only pile up as
    // orphan temp files, so remove it too.
    try { fs.rmSync(path.join(dataDir, 'files'), { recursive: true, force: true }); } catch { /* ignore */ }
    freshDatabasePrepared = true;
  }
  const tdl = require('tdl');
  const { getTdjson } = require('prebuilt-tdlib');
  if (!tdlConfigured) {
    // tdl.configure() may only run once per process; snapshots reopen TDLib
    // with a fresh client, so keep the process-wide configuration and reuse it.
    tdl.configure({ tdjson: getTdjson(), verbosityLevel: 1 });
    tdlConfigured = true;
  }
  client = tdl.createClient({
    apiId,
    apiHash,
    databaseDirectory: path.join(dataDir, 'database'),
    filesDirectory: path.join(dataDir, 'files'),
    systemLanguageCode: 'en',
    deviceModel: 'FMGE Video Library Web',
    applicationVersion: '1.0.0',
  });
  const thisClient = client;
  thisClient.on('error', error => console.error('TDLib client error:', error?.message || error));
  thisClient.on('update', update => {
    if ((update._ || update['@type']) === 'updateAuthorizationState') {
      const nextState = update.authorization_state._ || update.authorization_state['@type'];
      console.log('TDLib authorization state:', nextState);
      if (nextState === 'authorizationStateClosed' && !snapshotTask && !shutdownStarted && client === thisClient) {
        // The Telegram session was closed/terminated outside a snapshot or
        // shutdown. Drop this dead client so the next request starts a fresh
        // TDLib client and the OTP sign-in flow again instead of hanging.
        console.log('TDLib client closed unexpectedly; a fresh sign-in will start on the next request.');
        client = null;
        authState = null;
        freshDatabasePrepared = false;
        otpRequestedThisBoot = false;
        return;
      }
      setState(nextState);
    }
  });
  startTelegramLogin();
  try {
    const state = await thisClient.invoke({ _: 'getAuthorizationState' });
    setState(state.authorization_state._ || state.authorization_state['@type']);
  } catch (e) {
    console.log('Could not get initial auth state, will rely on updates');
  }
  if (reopeningClient) {
    // Requests arriving right after a snapshot should wait for the restored
    // session to become ready instead of failing with "sign-in not complete".
    await waitForTelegramReady(15_000);
    reopeningClient = false;
  }
  return thisClient;
}

async function api(req, res, pathname) {
  try {
    if (pathname === '/api/license/status' && req.method === 'GET') {
      if (LICENSE_AUTH_DISABLED) {
        return json(res, 200, { configured: true, authenticated: true, identifier: 'license-auth-disabled', expiry: null });
      }
      try {
        const config = cgauthConfig();
        const session = readLicenseSession(req);
        if (!session) return json(res, 200, { configured: true, authenticated: false });
        return json(res, 200, { configured: true, authenticated: true, identifier: session.identifier, expiry: session.licenseExpiry || null });
      } catch (error) {
        return json(res, 503, { configured: false, error: error.message });
      }
    }
    if (pathname === '/healthz' && req.method === 'GET') {
      return json(res, 200, {
        ok: true,
        boot: BOOT_ID,
        telegram: { state: authState, restoredFrom, lastSnapshotAt: lastSnapshotAt || null },
        storage: { keyValue: persist.hasKeyValue(), postgres: persist.hasPostgres() },
      });
    }
    if (pathname === '/api/license/login' && req.method === 'POST') {
      if (LICENSE_AUTH_DISABLED) {
        return json(res, 200, { ok: true, identifier: 'license-auth-disabled', expiry: null });
      }
      const nowSeconds = Math.floor(Date.now() / 1000);
      const body = await readBody(req);
      const licenseKey = String(body.licenseKey || '').trim();
      const hwid = String(body.hwid || crypto.randomBytes(16).toString('hex')).trim();

      const config = cgauthConfig();
      const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
      const attemptKey = `fmge:license:attempts:${crypto.createHash('sha256').update(clientIp).digest('hex').slice(0, 24)}`;
      const localCount = localLicenseAttempts(clientIp);
      const attempts = await persist.incrementCounter(attemptKey, 600);
      if (localCount > 30 || (attempts && attempts.count > 30)) return json(res, 429, { error: safeCgauthError('RATE_LIMIT_EXCEEDED') });
      const { identifier, expiry, hwid: verifiedHwid } = await verifyCgauthLicense(licenseKey, hwid);

      const session = {
        identifier,
        hwid: verifiedHwid,
        app: config.appName,
        boot: BOOT_ID,
        iat: nowSeconds,
        exp: nowSeconds + LICENSE_SESSION_SECONDS,
        licenseExpiry: expiry || null,
      };
      setLicenseCookie(req, res, session);
      return json(res, 200, { ok: true, identifier: session.identifier, expiry: session.licenseExpiry });
    }
    if (pathname === '/api/license/logout' && req.method === 'POST') {
      res.setHeader('set-cookie', `${LICENSE_COOKIE}=; ${licenseCookieFlags(req)}; Max-Age=0`);
      return json(res, 200, { ok: true });
    }
    // Telegram sign-in happens first (no license needed); the CGAuth license
    // key is only required afterwards, before any library/media endpoint.
    if (process.env.DISABLE_KEY_AUTH === 'true') {
      // Key auth disabled for development/testing
    } else {
      const licenseFreeTelegramRoutes = new Set(['/api/status', '/api/send-code', '/api/verify-code', '/api/verify-password']);
      if (pathname.startsWith('/api/') && !licenseFreeTelegramRoutes.has(pathname) && !readLicenseSession(req)) {
        return json(res, 401, { error: 'Sign in with a valid FMGE license to continue.', authRequired: true });
      }
    }
    if (pathname === '/api/status' && req.method === 'GET') {
      if (!hasTelegramApiCredentials()) {
        return json(res, 200, { configured: false, step: 'phone' });
      }
      try {
        const tg = await getClient();
        await waitForState([
          'authorizationStateWaitPhoneNumber',
          'authorizationStateWaitCode',
          'authorizationStateWaitPassword',
          'authorizationStateReady',
        ]);
        let step = currentAuthStep();
        if (step === 'phone' && /^\+[1-9]\d{7,14}$/.test(presetPhone)) {
          otpRequestedThisBoot = true;
          step = await submitPhoneNumber(presetPhone);
          if (step === 'password' && presetPassword) {
            try {
              await tg.invoke({ _: 'checkPassword', password: presetPassword });
              await waitForState(['authorizationStateReady'], 15000);
              step = currentAuthStep();
            } catch (e) {
              console.log('Password check failed:', e?.message || e);
            }
          }
        }
        if (step === 'code' || step === 'password') otpRequestedThisBoot = true;
        return json(res, 200, { configured: true, step });
      } catch (error) {
        if (error.statusCode) return json(res, 200, { configured: false, step: 'phone' });
        throw error;
      }
    }
    if (pathname === '/api/chats' && req.method === 'GET') {
      const tg = await getClient();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const chatsResult = await tg.invoke({ _: 'getChats', chat_list: { _: 'chatListMain' }, limit: 60 });
      const chats = await Promise.all((chatsResult.chat_ids || []).map(async id => {
        try {
          const chat = await tg.invoke({ _: 'getChat', chat_id: id });
          const last = chat.last_message;
          const text = last?.content?._ === 'messageText' ? last.content.text?.text : '';
          return { id: String(chat.id), title: chat.title || 'Telegram chat', lastMessage: text || '', unread: chat.unread_count || 0 };
        } catch { return null; }
      }));
      return json(res, 200, { chats: chats.filter(Boolean) });
    }
    if (pathname === '/api/channels' && req.method === 'GET') {
      const tg = await getClient();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const lists = await Promise.all([
        tg.invoke({ _: 'getChats', chat_list: { _: 'chatListMain' }, limit: 100 }),
        tg.invoke({ _: 'getChats', chat_list: { _: 'chatListArchive' }, limit: 100 }),
      ]);
      const ids = [...new Set(lists.flatMap(result => result.chat_ids || []))];
      const channels = await Promise.all(ids.map(async id => {
        try {
          const chat = await tg.invoke({ _: 'getChat', chat_id: id });
          const isSupergroup = chat.type?._ === 'chatTypeSupergroup';
          const isBasicGroup = chat.type?._ === 'chatTypeBasicGroup';
          if (!isSupergroup && !isBasicGroup) return null;
          const isChannel = isSupergroup && Boolean(chat.type.is_channel);
          const group = isSupergroup ? await tg.invoke({ _: 'getSupergroup', supergroup_id: chat.type.supergroup_id }) : null;
          const isForum = Boolean(group?.is_forum);
          if (!isChannel && !isForum && !/arise medical academy/i.test(chat.title)) return null;
          return { id: String(chat.id), title: chat.title, type: chat.type._, isChannel, isForum, protected: Boolean(chat.has_protected_content) };
        } catch { return null; }
      }));
      const inviteLinks = String(process.env.TELEGRAM_EXTRA_CHAT_INVITE_LINKS || '').split(/[;,]/).map(link => link.trim()).filter(Boolean);
      for (const inviteLink of inviteLinks) {
        try {
          const info = await tg.invoke({ _: 'checkChatInviteLink', invite_link: inviteLink });
          if (!info.chat_id || channels.some(channel => channel?.id === String(info.chat_id))) continue;
          const chat = await tg.invoke({ _: 'getChat', chat_id: info.chat_id });
          const isSupergroup = chat.type?._ === 'chatTypeSupergroup';
          const group = isSupergroup ? await tg.invoke({ _: 'getSupergroup', supergroup_id: chat.type.supergroup_id }) : null;
          channels.push({ id: String(chat.id), title: chat.title || info.title || 'Telegram group', type: chat.type?._ || 'unknown', isChannel: Boolean(isSupergroup && chat.type.is_channel), isForum: Boolean(group?.is_forum), protected: Boolean(chat.has_protected_content) });
        } catch (error) {
          console.error('Could not resolve configured Telegram invite:', error?.message || error);
        }
      }
      const available = channels.filter(Boolean).sort((a, b) => {
        const titleRank = Number(!/^Arise Medical Academy$/i.test(a.title)) - Number(!/^Arise Medical Academy$/i.test(b.title));
        if (titleRank) return titleRank;
        const kindRank = item => item.isChannel ? 1 : item.isForum ? 2 : 0;
        return kindRank(a) - kindRank(b) || a.title.localeCompare(b.title);
      });
      return json(res, 200, { channels: available });
    }
    if (pathname === '/api/invite-preview' && req.method === 'POST') {
      const body = await readBody(req);
      const invite = String(body.inviteLink || '').trim();
      let parsed;
      try { parsed = new URL(invite); } catch { return json(res, 400, { error: 'Invalid Telegram invite link.' }); }
      if (!['t.me', 'telegram.me', 'www.t.me'].includes(parsed.hostname.toLowerCase()) || !/^\/(?:\+[A-Za-z0-9_-]+|joinchat\/[A-Za-z0-9_-]+)\/?$/.test(parsed.pathname)) {
        return json(res, 400, { error: 'Enter a Telegram group invite link.' });
      }
      const tg = await getClient();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const info = await tg.invoke({ _: 'checkChatInviteLink', invite_link: invite });
      return json(res, 200, {
        title: info.title,
        chatId: info.chat_id ? String(info.chat_id) : null,
        type: info.type?._ || 'unknown',
        memberCount: info.member_count || 0,
        isPublic: Boolean(info.is_public),
        joinRequestRequired: Boolean(info.creates_join_request),
      });
    }
    if (pathname === '/api/media' && req.method === 'GET') {
      const tg = await getClient();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      scheduleWarmCourseVideos(500);
      const chatId = Number(new URL(req.url, 'http://localhost').searchParams.get('chatId'));
      const query = new URL(req.url, 'http://localhost').searchParams.get('q') || '';
      const topicIdParam = new URL(req.url, 'http://localhost').searchParams.get('topicId');
      const topicId = topicIdParam ? Number(topicIdParam) : null;
      if (!Number.isSafeInteger(chatId)) return json(res, 400, { error: 'Choose a Telegram channel.' });
      const chat = chatId === -1005955747212 ? await getCourseChat(tg) : await tg.invoke({ _: 'getChat', chat_id: chatId });
      if (!['chatTypeSupergroup', 'chatTypeBasicGroup'].includes(chat.type?._)) return json(res, 400, { error: 'Choose a Telegram channel or group.' });
      const messages = [];
      let cursor = 0;
      const pageLimit = query ? 1 : 10;
      for (let page = 0; page < pageLimit; page++) {
        const found = await tg.invoke({ _: 'searchChatMessages', chat_id: chatId, topic_id: topicId ? { _: 'messageTopicForum', forum_topic_id: topicId } : null, query, sender_id: null, from_message_id: cursor, offset: 0, limit: 100, filter: { _: 'searchMessagesFilterVideo' } });
        const batch = found.messages || [];
        if (!batch.length) break;
        messages.push(...batch);
        const next = found.next_from_message_id || 0;
        if (!next || next === cursor) break;
        cursor = next;
      }
      const documents = await tg.invoke({ _: 'searchChatMessages', chat_id: chatId, topic_id: topicId ? { _: 'messageTopicForum', forum_topic_id: topicId } : null, query, sender_id: null, from_message_id: 0, offset: 0, limit: 100, filter: { _: 'searchMessagesFilterDocument' } });
      messages.push(...(documents.messages || []));
      const videos = messages.flatMap(message => {
        const content = message.content;
        if (!content || !['messageVideo', 'messageDocument'].includes(content._)) return [];
        const video = content._ === 'messageVideo' ? content.video : content.document;
        const file = content._ === 'messageVideo' ? video?.video : video?.document;
        const mime = video?.mime_type || '';
        if (!file || (content._ === 'messageDocument' && !mime.startsWith('video/') && !/\.(mp4|m4v|webm|mov|mkv|avi)$/i.test(video?.file_name || ''))) return [];
        rememberVideoFromMessage(chatId, chat, message);
        const caption = content._ === 'messageVideo' ? content.caption?.text || '' : content.caption?.text || '';
        const titleLine = caption.split(/\r?\n/).find(line => line.trim()) || video.file_name || 'Telegram video';
        const topics = [...new Set([...caption.matchAll(/#([\p{L}\p{N}_-]+)/gu)].map(match => match[1]))];
        return [{ id: String(message.id), title: titleLine.replace(/#[\p{L}\p{N}_-]+/gu, '').trim() || 'Telegram video', caption, topics, duration: video.duration || 0, mimeType: normalizeVideoMimeType(video), fileName: video.file_name || '', protected: Boolean(chat.has_protected_content || message.can_be_saved === false) }];
      });
      return json(res, 200, { videos });
    }
    if (pathname === '/api/subjects' && req.method === 'GET') {
      const tg = await getClient();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      scheduleWarmCourseVideos(500);
      const chatId = -1005955747212;
      const chat = await getCourseChat(tg);
      if (chat.type?._ !== 'chatTypeSupergroup') return json(res, 404, { error: 'The configured subject group is unavailable.' });
      const result = await tg.invoke({ _: 'getForumTopics', chat_id: chatId, query: '', offset_date: 0, offset_message_id: 0, offset_message_thread_id: 0, limit: 100 });
      const subjects = (result.topics || []).map(topic => ({ id: String(topic.info?.message_thread_id || topic.message_thread_id || topic.info?.forum_topic_id || topic.forum_topic_id || topic.info?.id || topic.id || topic.top_message_id || ''), name: topic.info?.name || topic.name || 'Untitled subject' })).filter(subject => subject.id && !/^general$/i.test(subject.name));
      return json(res, 200, { subjects });
    }
    if (pathname === '/api/audio' && req.method === 'GET') {
      const tg = await getClient();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const chatId = Number(new URL(req.url, 'http://localhost').searchParams.get('chatId'));
      if (!Number.isSafeInteger(chatId)) return json(res, 400, { error: 'Choose a Telegram chat.' });
      const chat = await tg.invoke({ _: 'getChat', chat_id: chatId });
      const messages = [];
      for (const filter of ['searchMessagesFilterAudio', 'searchMessagesFilterVoiceNote']) {
        const found = await tg.invoke({ _: 'searchChatMessages', chat_id: chatId, topic_id: null, query: '', sender_id: null, from_message_id: 0, offset: 0, limit: 100, filter: { _: filter } });
        messages.push(...(found.messages || []));
      }
      const audio = messages.map(message => {
        const content = message.content;
        if (content?._ === 'messageAudio') return { id: String(message.id), title: content.audio.title || content.audio.file_name || 'Telegram audio', performer: content.audio.performer || '', duration: content.audio.duration || 0, mimeType: content.audio.mime_type || 'audio/mpeg', protected: Boolean(chat.has_protected_content || message.can_be_saved === false) };
        if (content?._ === 'messageVoiceNote') return { id: String(message.id), title: content.caption?.text || 'Voice message', performer: '', duration: content.voice_note.duration || 0, mimeType: content.voice_note.mime_type || 'audio/ogg', protected: Boolean(chat.has_protected_content || message.can_be_saved === false) };
        return null;
      }).filter(Boolean);
      return json(res, 200, { audio });
    }
    if (pathname === '/api/audio-file' && (req.method === 'GET' || req.method === 'HEAD')) {
      lastMediaActivityAt = Date.now();
      const tg = await getClient();
      if (!(await waitForTelegramReady())) return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const query = new URL(req.url, 'http://localhost').searchParams;
      const chatId = Number(query.get('chatId'));
      const messageId = Number(query.get('messageId'));
      if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(messageId)) return json(res, 400, { error: 'Invalid audio.' });
      const chat = await tg.invoke({ _: 'getChat', chat_id: chatId });
      const message = await tg.invoke({ _: 'getMessage', chat_id: chatId, message_id: messageId });
      if (chat.has_protected_content || message.can_be_saved === false) return json(res, 403, { error: 'This chat restricts audio playback here.' });
      const content = message.content;
      const media = content?._ === 'messageAudio' ? content.audio : content?._ === 'messageVoiceNote' ? content.voice_note : null;
      const file = content?._ === 'messageAudio' ? media?.audio : media?.voice;
      if (!file?.id) return json(res, 404, { error: 'Audio file not found.' });
      return streamTelegramFile(req, res, tg, file, media.mime_type || 'audio/mpeg');
    }
    if (pathname === '/api/video-progress' && req.method === 'GET') {
      const tg = await getClient();
      if (!(await waitForTelegramReady())) return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const query = new URL(req.url, 'http://localhost').searchParams;
      const chatId = Number(query.get('chatId'));
      const messageId = Number(query.get('messageId'));
      if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(messageId)) return json(res, 400, { error: 'Invalid video.' });
      const chat = await tg.invoke({ _: 'getChat', chat_id: chatId });
      const message = await tg.invoke({ _: 'getMessage', chat_id: chatId, message_id: messageId });
      if (!['chatTypeSupergroup', 'chatTypeBasicGroup'].includes(chat.type?._)) return json(res, 400, { error: 'Choose a Telegram channel or group.' });
      if (chat.has_protected_content || message.can_be_saved === false) return json(res, 403, { error: 'This channel restricts playback.' });
      const content = message.content;
      const video = content?._ === 'messageVideo'
        ? content.video
        : content?._ === 'messageDocument' && (content.document?.mime_type?.startsWith('video/') || /\.(mp4|m4v|webm|mov|mkv|avi)$/i.test(content.document?.file_name || ''))
          ? content.document
          : null;
      const file = content?._ === 'messageVideo' ? video?.video : video?.document;
      if (!file?.id) return json(res, 404, { error: 'Video file not found.' });
      const total = Number(file.size || file.expected_size || 0);
      const state = await tg.invoke({ _: 'getFile', file_id: file.id });
      const localPath = state.local?.path || null;
      const downloaded = localPath && fs.existsSync(localPath) ? fs.statSync(localPath).size : 0;
      const completed = Boolean(state.local?.is_downloading_completed);
      return json(res, 200, { total, downloaded: completed ? total : Math.min(downloaded, total), completed });
    }
    if (pathname === '/api/video' && (req.method === 'GET' || req.method === 'HEAD')) {
      lastMediaActivityAt = Date.now();
      const tg = await getClient();
      if (!(await waitForTelegramReady())) return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      const query = new URL(req.url, 'http://localhost').searchParams;
      const chatId = Number(query.get('chatId'));
      const messageId = Number(query.get('messageId'));
      console.log(`Video ${req.method} msg=${messageId} range=${req.headers.range || 'none'} state=${authState}`);
      if (!Number.isSafeInteger(chatId) || !Number.isSafeInteger(messageId)) return json(res, 400, { error: 'Invalid video.' });
      const cachedMeta = getVideoMeta(chatId, messageId);
      if (cachedMeta) {
        if (cachedMeta.status) return json(res, cachedMeta.status, { error: cachedMeta.error });
        return streamTelegramFile(req, res, tg, { id: cachedMeta.fileId, size: cachedMeta.size, expected_size: cachedMeta.size }, cachedMeta.mimeType);
      }
      const chat = await tg.invoke({ _: 'getChat', chat_id: chatId });
      const message = await tg.invoke({ _: 'getMessage', chat_id: chatId, message_id: messageId });
      if (!['chatTypeSupergroup', 'chatTypeBasicGroup'].includes(chat.type?._)) {
        rememberVideoMeta(chatId, messageId, { status: 400, error: 'Choose a Telegram channel or group.' });
        return json(res, 400, { error: 'Choose a Telegram channel or group.' });
      }
      if (chat.has_protected_content || message.can_be_saved === false) {
        rememberVideoMeta(chatId, messageId, { status: 403, error: 'This channel does not allow video playback here.' });
        return json(res, 403, { error: 'This channel does not allow video playback here.' });
      }
      const meta = rememberVideoFromMessage(chatId, chat, message);
      if (!meta) return json(res, 404, { error: 'Video file not found.' });
      return streamTelegramFile(req, res, tg, { id: meta.fileId, size: meta.size, expected_size: meta.size }, meta.mimeType);
    }
    if (pathname === '/api/history' && req.method === 'POST') {
      const body = await readBody(req);
      const tg = await getClient();
      const chatId = Number(body.chatId);
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      if (!Number.isSafeInteger(chatId)) return json(res, 400, { error: 'Invalid conversation.' });
      await tg.invoke({ _: 'openChat', chat_id: chatId });
      const history = await tg.invoke({ _: 'getChatHistory', chat_id: chatId, from_message_id: 0, offset: 0, limit: 50, only_local: false });
      const messages = (history.messages || []).map(message => ({
        id: String(message.id),
        mine: Boolean(message.is_outgoing),
        text: message.content?._ === 'messageText' ? message.content.text?.text || '' : `[${(message.content?._ || 'message').replace(/^message/, '').replace(/([A-Z])/g, ' $1').toLowerCase()}]`,
        date: message.date,
      })).reverse();
      return json(res, 200, { messages });
    }
    if (pathname === '/api/send-message' && req.method === 'POST') {
      const body = await readBody(req);
      const tg = await getClient();
      const chatId = Number(body.chatId);
      const text = String(body.text || '').trim();
      if (authState !== 'authorizationStateReady') return json(res, 401, { error: 'Telegram sign-in is not complete.' });
      if (!Number.isSafeInteger(chatId) || !text || text.length > 4096) return json(res, 400, { error: 'Enter a message of up to 4,096 characters.' });
      const sent = await tg.invoke({ _: 'sendMessage', chat_id: chatId, input_message_content: { _: 'inputMessageText', text: { _: 'formattedText', text } } });
      return json(res, 200, { message: { id: String(sent.id), mine: true, text, date: sent.date } });
    }
    if (pathname.startsWith('/api/')) {
      const body = await readBody(req);
      const tg = await getClient();
      if (pathname === '/api/send-code' && req.method === 'POST') {
        // The browser never sends (or sees) the course account's phone number;
        // fall back to the server-side preset from private environment config.
        const phone = String(body.phone || presetPhone || '').replace(/[\s()-]/g, '');
        if (!/^\+[1-9]\d{7,14}$/.test(phone)) return json(res, 400, { error: 'Telegram sign-in is not available right now. Try again later.' });
        const step = await submitPhoneNumber(phone);
        return json(res, 200, { ok: true, step, ...(step === 'code' ? { message: 'Telegram sent a login code to your course account.' } : {}) });
      }
      if (pathname === '/api/verify-code' && req.method === 'POST') {
        const code = String(body.code || '').trim();
        if (!/^\d{4,8}$/.test(code)) return json(res, 400, { error: 'Enter the numeric code Telegram sent you.' });
        const resolveCode = await waitForCredential('code');
        const outcome = waitForAuthResult(['authorizationStateWaitPassword', 'authorizationStateReady'], 'code');
        delete credentials.code;
        resolveCode(code);
        try {
          await outcome;
        } catch (error) {
          if (/incorrect/i.test(String(error?.message || ''))) return json(res, 400, { error: error.message });
          throw error;
        }
        return json(res, 200, { ok: true, step: authState.includes('WaitPassword') ? 'password' : authState.includes('Ready') ? 'ready' : 'code' });
      }
      if (pathname === '/api/verify-password' && req.method === 'POST') {
        const password = String(body.password || '');
        if (!password || password.length > 1024) return json(res, 400, { error: 'Enter your Telegram two-step verification password.' });
        const resolvePassword = await waitForCredential('password');
        const outcome = waitForAuthResult(['authorizationStateReady'], 'password');
        delete credentials.password;
        resolvePassword(password);
        try {
          await outcome;
        } catch (error) {
          if (/incorrect/i.test(String(error?.message || ''))) return json(res, 400, { error: error.message });
          throw error;
        }
        return json(res, 200, { ok: true, step: 'ready' });
      }
      return json(res, 404, { error: 'Not found.' });
    }
    return staticFile(req, res, pathname);
  } catch (error) {
    const licenseRoute = pathname.startsWith('/api/license/');
    console.error(`${licenseRoute ? 'CGAuth' : 'Telegram'} request failed:`, error?.message || error);
    json(res, error.statusCode || 400, { error: licenseRoute || error.statusCode === 503 ? error.message : safeError(error) });
  }
}

function staticFile(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return json(res, 400, { error: 'Invalid path.' }); }
  const fileName = decoded === '/' ? 'index.html' : decoded.slice(1);
  if (!['index.html', 'style.css', 'library.css', 'config.js', 'login.js'].includes(fileName)) return json(res, 404, { error: 'Not found.' });
  const filePath = path.resolve(publicDir, fileName);
  if (!filePath.startsWith(publicDir + path.sep)) return json(res, 403, { error: 'Forbidden.' });
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return json(res, 404, { error: 'Not found.' });
  const type = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' }[path.extname(filePath)] || 'application/octet-stream';
  res.writeHead(200, { 'content-type': type, 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
  fs.createReadStream(filePath).pipe(res);
}

function streamVideo(req, res, filePath, mimeType) {
  const size = fs.statSync(filePath).size;
  const range = req.headers.range;
  res.setHeader('content-type', mimeType);
  res.setHeader('accept-ranges', 'bytes');
  res.setHeader('cache-control', 'private, no-store');
  if (!range) {
    res.writeHead(200, { 'content-length': size });
    return fs.createReadStream(filePath).pipe(res);
  }
  const match = range.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) {
    res.writeHead(416, { 'content-range': `bytes */${size}` });
    return res.end();
  }
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[2] && match[1] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start >= size || end < start) {
    res.writeHead(416, { 'content-range': `bytes */${size}` });
    return res.end();
  }
  res.writeHead(206, { 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}` });
  fs.createReadStream(filePath, { start, end }).pipe(res);
}

const server = http.createServer((req, res) => {
  activeRequests += 1;
  let counted = true;
  const done = () => {
    if (!counted) return;
    counted = false;
    activeRequests = Math.max(0, activeRequests - 1);
    if (activeRequests === 0 && pendingSnapshot && !shutdownStarted) scheduleSnapshot('idle', 5000);
  };
  res.on('finish', done);
  res.on('close', done);
  const allowedOrigins = String(process.env.ALLOWED_ORIGIN || '').split(/[;,\s]+/).map(origin => origin.trim()).filter(Boolean);
  if (allowedOrigins.length && allowedOrigins.includes(req.headers.origin)) {
    res.setHeader('access-control-allow-origin', req.headers.origin);
    res.setHeader('access-control-allow-credentials', 'true');
    res.setHeader('vary', 'Origin');
    res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    res.setHeader('access-control-allow-headers', 'content-type, range');
    res.setHeader('access-control-expose-headers', 'content-length, content-range, accept-ranges');
  }
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  api(req, res, url.pathname);
});

server.listen(port, '0.0.0.0', () => {
  console.log(`FMGE Telegram API listening on port ${port} (boot ${BOOT_ID}, persistence: key-value=${persist.hasKeyValue()} postgres=${persist.hasPostgres()})`);
  if (!OTP_ONLY_LOGIN && SNAPSHOT_INTERVAL_MS > 0) {
    setInterval(() => {
      if (!shutdownStarted && authState === 'authorizationStateReady' && activeRequests === 0) {
        snapshotSession('interval').catch(() => {});
      }
    }, SNAPSHOT_INTERVAL_MS).unref?.();
  }
});

async function shutdown(signal) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  console.log(`Received ${signal}; saving Telegram session before shutdown...`);
  clearTimeout(snapshotTimer);
  const forceExit = setTimeout(() => process.exit(0), 25_000);
  forceExit.unref?.();
  try {
    server.close();
    await snapshotSession('shutdown');
    await persist.closePersistence();
  } catch (error) {
    console.error('Shutdown cleanup failed:', error?.message || error);
  }
  process.exit(0);
}

process.on('SIGTERM', () => { shutdown('SIGTERM'); });
process.on('SIGINT', () => { shutdown('SIGINT'); });
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Promise Rejection:', reason);
  // Optionally, attempt a graceful restart or exit after a delay.
  setTimeout(() => { process.exit(1); }, 5_000);
});
