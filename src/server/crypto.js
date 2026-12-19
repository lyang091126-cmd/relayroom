import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Excludes ambiguous chars: 0, O, 1, I, L
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generateRoomCode(length = 6) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .trim();
}

export function isValidRoomCode(code) {
  const normalized = normalizeRoomCode(code);
  return /^[A-Z0-9]{4,12}$/.test(normalized);
}

export function generateScopedToken(prefix = 'agk') {
  return `${prefix}_${crypto.randomBytes(20).toString('base64url')}`;
}

export function generateId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

export function timingSafeEqualHex(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

let cachedMasterKey = null;

function getMasterKey(dataDir) {
  if (cachedMasterKey) return cachedMasterKey;
  if (process.env.CHATROOM_SECRET_KEY) {
    cachedMasterKey = crypto
      .createHash('sha256')
      .update(process.env.CHATROOM_SECRET_KEY)
      .digest();
    return cachedMasterKey;
  }
  if (dataDir) {
    const keyFile = path.join(dataDir, '.local_master_key');
    try {
      if (fs.existsSync(keyFile)) {
        const hex = fs.readFileSync(keyFile, 'utf8').trim();
        if (hex.length === 64) {
          cachedMasterKey = Buffer.from(hex, 'hex');
          return cachedMasterKey;
        }
      }
      fs.mkdirSync(dataDir, { recursive: true });
      const fresh = crypto.randomBytes(32);
      fs.writeFileSync(keyFile, fresh.toString('hex'), { mode: 0o600 });
      cachedMasterKey = fresh;
      return cachedMasterKey;
    } catch {
      // Fallback to ephemeral session key if filesystem is read-only
    }
  }
  cachedMasterKey = crypto.randomBytes(32);
  return cachedMasterKey;
}

export function encryptJson(obj, dataDir) {
  if (!obj) return null;
  const key = getMasterKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify(obj);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64'),
  });
}

export function decryptJson(payloadStr, dataDir) {
  if (!payloadStr) return null;
  try {
    const payload = JSON.parse(payloadStr);
    if (!payload || payload.v !== 1) return null;
    const key = getMasterKey(dataDir);
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(payload.data, 'base64')),
      decipher.final(),
    ]);
    return JSON.parse(dec.toString('utf8'));
  } catch {
    return null;
  }
}

export function estimateTokens(text) {
  if (!text) return 0;
  // Mixed CJK/English conservative token heuristic (~2.2 chars/token)
  return Math.max(1, Math.ceil(String(text).length / 2.2));
}
