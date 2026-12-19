/**
 * Real-time DLP Privacy Scrubber Middleware.
 * Runs BEFORE persistence and broadcast. Never stores or logs raw secrets/PII.
 */

const SCRUB_RULES = [
  // API keys & cloud/git tokens
  {
    type: 'API_KEY',
    replacement: '[REDACTED_SECRET]',
    regex: /\b(?:sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|agk_[A-Za-z0-9_-]{16,}|ht_[A-Za-z0-9_-]{16,})\b/g,
  },
  // JWT tokens
  {
    type: 'JWT_TOKEN',
    replacement: '[REDACTED_SECRET]',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  },
  // Authorization Bearer tokens
  {
    type: 'BEARER_TOKEN',
    replacement: 'Bearer [REDACTED_SECRET]',
    regex: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/gi,
  },
  // Database connection strings with credentials
  {
    type: 'DB_CONN_STRING',
    replacement: '[REDACTED_SECRET]',
    regex: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>]+/gi,
  },
  // Inline password / secret assignments
  {
    type: 'PASSWORD_FIELD',
    replacement: '$1=[REDACTED_SECRET]',
    regex: /\b(password|passwd|pwd|secret|api_key|apikey|access_token|private_key)\s*[:=]\s*["']?[^\s"',;]{4,}["']?/gi,
  },
  // PEM private key blocks
  {
    type: 'PRIVATE_KEY_BLOCK',
    replacement: '[REDACTED_SECRET]',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  },
  // Local filesystem paths (macOS / Linux home & Windows user dirs)
  {
    type: 'LOCAL_PATH',
    replacement: '[REDACTED_PATH]',
    regex: /(?:\/Users\/[^\s"'`,;)\]}，。！？、；：（）【】「」]+|\/home\/[^\s"'`,;)\]}，。！？、；：（）【】「」]+|[A-Za-z]:\\Users\\[^\s"'`,;)\]}，。！？、；：（）【】「」]+)/g,
  },
  // Private LAN IPs (10.x.x.x, 192.168.x.x, 172.16-31.x.x)
  {
    type: 'PRIVATE_IP',
    replacement: '[REDACTED_IP]',
    regex: /\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})\b/g,
  },
  // Chinese mobile phone numbers (13x-19x)
  {
    type: 'PHONE_NUMBER',
    replacement: '[REDACTED_PII]',
    regex: /(?<![0-9A-Za-z])(?:\+?86[-\s]?)?1[3-9]\d{9}(?![0-9A-Za-z])/g,
  },
  // Email addresses
  {
    type: 'EMAIL',
    replacement: '[REDACTED_PII]',
    regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  // Chinese 18-digit National ID
  {
    type: 'NATIONAL_ID',
    replacement: '[REDACTED_PII]',
    regex: /(?<![0-9])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9])/g,
  },
  // Bank / credit card numbers (16-19 digits, optional spaces/hyphens)
  {
    type: 'BANK_CARD',
    replacement: '[REDACTED_PII]',
    regex: /(?<![0-9])(?:\d{4}[-\s]?){3}\d{4,7}(?![0-9])/g,
  },
];

export function scrubText(text) {
  if (!text || typeof text !== 'string') {
    return { cleaned: String(text || ''), wasRedacted: false, redactedTypes: [], hitCount: 0 };
  }
  let cleaned = text;
  const typesSet = new Set();
  let hitCount = 0;

  for (const rule of SCRUB_RULES) {
    cleaned = cleaned.replace(rule.regex, (...args) => {
      typesSet.add(rule.type);
      hitCount += 1;
      if (typeof rule.replacement === 'string' && rule.replacement.includes('$1')) {
        return rule.replacement.replace('$1', args[1] || 'secret');
      }
      return rule.replacement;
    });
  }

  return {
    cleaned,
    wasRedacted: typesSet.size > 0,
    redactedTypes: Array.from(typesSet),
    hitCount,
  };
}

export function scrubPayload({ userIntentMd = '', contentMd = '', title = '' }) {
  const rIntent = scrubText(userIntentMd);
  const rContent = scrubText(contentMd);
  const rTitle = scrubText(title);

  const types = Array.from(
    new Set([...rIntent.redactedTypes, ...rContent.redactedTypes, ...rTitle.redactedTypes])
  );
  const hitCount = rIntent.hitCount + rContent.hitCount + rTitle.hitCount;

  return {
    userIntentMd: rIntent.cleaned,
    contentMd: rContent.cleaned,
    title: rTitle.cleaned,
    wasRedacted: types.length > 0,
    redactedTypes: types,
    hitCount,
  };
}
