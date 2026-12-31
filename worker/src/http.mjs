export const MAX_REQUEST_BYTES = 1024 * 1024;

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const json = (data, status = 200) => Response.json(data, { status });

export async function readJson(request) {
  const tooLarge = () => new HttpError(413, 'request too large');
  if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) throw tooLarge();
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_REQUEST_BYTES) throw tooLarge();
  let value;
  try { value = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new HttpError(400, 'invalid JSON'); }
  if (value === null || typeof value !== 'object') throw new HttpError(400, 'JSON object required');
  return value;
}

const digest = text => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));

export async function requireToken(request, expected) {
  // An unset secret must never authenticate anyone.
  if (!expected) throw new HttpError(503, 'token is not configured');
  const given = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  if (!crypto.subtle.timingSafeEqual(a, b)) throw new HttpError(401, 'unauthorized');
}

export function text(value, name, max, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `${name} is required`);
    return null;
  }
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be a string`);
  // Cutting text silently would lose data while reporting success.
  if (value.length > max) throw new HttpError(400, `${name} is longer than ${max} characters`);
  return value;
}
