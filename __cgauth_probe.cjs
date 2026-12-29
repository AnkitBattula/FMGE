// Temporary CG Auth connectivity probe. Run and delete; never ship.
const crypto = require('node:crypto');
const API_URL = 'https://cgauth.com/api/v1/';
const API_KEY = '1f6e76c11944563e8c1595fca838321a1c1cacca9f0fbb06c536a2c05b17ec';
const API_SECRET = '21e458a8626574fc553cc60ffb72d7b5ec2ef8068a8e5f5cc97f4a9912c0db61';

function encryptPayload(params, secret) {
  const key = crypto.createHash('sha256').update(secret).digest();
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(params), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString('base64');
}
function verifyHmac(data, received, requestId, secret) {
  const computed = crypto.createHmac('sha256', secret).update(data + requestId).digest('hex');
  return computed.toLowerCase() === String(received).toLowerCase();
}
function decryptPayload(encrypted, secret) {
  const combined = Buffer.from(encrypted, 'base64');
  const key = crypto.createHash('sha256').update(secret).digest();
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, combined.subarray(0, 16));
  return Buffer.concat([decipher.update(combined.subarray(16)), decipher.final()]).toString('utf8');
}

(async () => {
  console.log('API_KEY length', API_KEY.length, 'SECRET length', API_SECRET.length);
  const requestId = crypto.createHash('sha256').update(Date.now() + crypto.randomBytes(16).toString('hex')).digest('hex');
  const payload = encryptPayload({
    api_secret: API_SECRET,
    type: 'license',
    key: 'ARISE-PROBE-INVALID-KEY',
    hwid: 'PROBEHWID0000000000000000000000000000000000000000000000000000',
    request_id: requestId,
    timestamp: String(Math.floor(Date.now() / 1000)),
  }, API_SECRET);
  const started = Date.now();
  try {
    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'accept': 'application/json, text/plain, */*',
        'accept-language': 'en-US,en;q=0.9',
        'origin': 'https://cgauth.com',
        'referer': 'https://cgauth.com/',
      },
      body: new URLSearchParams({ api_key: API_KEY, payload }).toString(),
    });
    const text = await response.text();
    console.log('HTTP', response.status, 'content-type', response.headers.get('content-type'), 'ms', Date.now() - started, 'len', text.length);
    console.log(text.slice(0, 600).replace(/\s+/g, ' '));
    try {
      const json = JSON.parse(text);
      console.log('keys', Object.keys(json));
      if (json.data && json.hmac && json.timestamp) {
        console.log('timestamp age', Math.floor(Date.now() / 1000) - Number(json.timestamp), 'hmac valid', verifyHmac(json.data, json.hmac, requestId, API_SECRET));
        console.log('decrypted:', decryptPayload(json.data, API_SECRET).slice(0, 800));
      }
    } catch (e) { console.log('not JSON:', e.message); }
  } catch (e) { console.log('FETCH ERROR', e.cause?.code || e.message); }
})();
