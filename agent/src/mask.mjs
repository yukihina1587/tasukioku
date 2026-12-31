import os from 'node:os';

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED:private-key]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, '$1 [REDACTED]'],
  [/\bsk[-_](?:live_|test_)?[A-Za-z0-9_-]{16,}/g, '[REDACTED:api-key]'],
  [/\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/g, '[REDACTED:github-token]'],
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]'],
  [/\bAIza[A-Za-z0-9_-]{30,}/g, '[REDACTED:google-key]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[REDACTED:slack-token]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED:jwt]'],
  [/([a-z][a-z0-9+.-]{0,30}:\/\/)[^/@\s:]+(?::[^/@\s]*)?@/gi, '$1[REDACTED]@'],
  // NAME=value, "name": "value" and prefixed names such as DB_PASSWORD or AWS_SECRET_ACCESS_KEY.
  [/((?:password|passwd|api[_-]?key|secret|token)[\w-]*["']?\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;}"']+)/gi, '$1[REDACTED]'],
  [/[A-Za-z]:\\Users\\[^\\\s]+/g, 'C:\\Users\\<user>'],
  [/\/(?:home|Users)\/[^/\s]+/g, '/home/<user>'],
];

// Catches common patterns only; it cannot find every secret.
export function mask(input, redactTerms = []) {
  let text = String(input ?? '');
  for (const [pattern, replacement] of RULES) text = text.replace(pattern, replacement);
  const user = os.userInfo().username;
  if (user.length > 2) text = text.replace(new RegExp(`([\\\\/])${escapeRegExp(user)}(?=[\\\\/])`, 'g'), '$1<user>');
  for (const term of redactTerms) if (term) text = text.replace(new RegExp(escapeRegExp(term), 'gi'), '[REDACTED:term]');
  return text;
}
