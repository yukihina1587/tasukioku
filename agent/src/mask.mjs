import os from 'node:os';
import { maskPatterns } from '../../spec/mask.mjs';

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Catches common patterns only; it cannot find every secret.
export function mask(input, redactTerms = []) {
  let text = maskPatterns(input);
  const user = os.userInfo().username;
  if (user.length > 2) text = text.replace(new RegExp(`([\\\\/])${escapeRegExp(user)}(?=[\\\\/])`, 'g'), '$1<user>');
  for (const term of redactTerms) if (term) text = text.replace(new RegExp(escapeRegExp(term), 'gi'), '[REDACTED:term]');
  return text;
}
