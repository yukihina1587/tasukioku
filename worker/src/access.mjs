// Optional sign-in to the viewer through Cloudflare Access, which adds a signed token to each request it lets in.
// Every doubt ends in "not signed in": the caller then asks for MCP_TOKEN, as it does without Access.
const JWKS_TTL_MS = 60 * 60 * 1000;
const JWKS_RETRY_MS = 60 * 1000;
const JWKS_TIMEOUT_MS = 5000;
const LEEWAY_S = 30;
const MAX_TOKEN_CHARS = 16384;
const MIN_KEY_BITS = 2048;
const RSA = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };

// The message goes to the Worker log, so it never holds the token or an address.
const refuse = reason => { throw new Error(reason); };

// Null when Access is not in use at all, which is the default.
function readConfig(env) {
  const [teamDomain, aud, allowed] = [env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD, env.ALLOWED_EMAILS].map(value => String(value ?? '').trim());
  if (!teamDomain && !aud && !allowed) return null;
  const emails = allowed.split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
  const domain = teamDomain.toLowerCase();
  // The keys are fetched from this name, so it has to be one of Cloudflare's.
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain)) refuse('ACCESS_TEAM_DOMAIN is missing or invalid');
  if (!aud) refuse('ACCESS_AUD is missing');
  if (!emails.length) refuse('ALLOWED_EMAILS is missing');
  return { teamDomain: domain, aud, emails };
}

function decode(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) refuse('malformed token');
  return Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}

function decodeJson(part) {
  const value = JSON.parse(new TextDecoder().decode(decode(part)));
  if (value === null || typeof value !== 'object') refuse('malformed token');
  return value;
}

function parse(token) {
  const parts = token.split('.');
  if (token.length > MAX_TOKEN_CHARS || parts.length !== 3) refuse('malformed token');
  try {
    return { header: decodeJson(parts[0]), claims: decodeJson(parts[1]), signature: decode(parts[2]), signed: new TextEncoder().encode(`${parts[0]}.${parts[1]}`) };
  } catch {
    // A parser's own message may quote the token.
    return refuse('malformed token');
  }
}

function checkClaims(claims, { teamDomain, aud, emails }, nowSeconds) {
  if (claims.iss !== `https://${teamDomain}`) refuse('issuer mismatch');
  if (![claims.aud].flat().includes(aud)) refuse('audience mismatch');
  const { iat, nbf = iat, exp } = claims;
  if (![iat, nbf, exp].every(Number.isFinite)) refuse('invalid time claim');
  if (exp + LEEWAY_S < nowSeconds) refuse('expired');
  if (Math.max(iat, nbf) - LEEWAY_S > nowSeconds) refuse('not valid yet');
  // Service tokens have no address and are refused here.
  if (typeof claims.email !== 'string' || !emails.includes(claims.email.toLowerCase())) refuse('address not allowed');
}

// A browser adds the Access cookie to requests other sites make as well, so a change must come from the viewer itself.
function fromViewer(request) {
  if (request.method === 'GET') return true;
  return request.headers.get('sec-fetch-site') === 'same-origin' || request.headers.get('origin') === new URL(request.url).origin;
}

export function createAccessCheck({ fetchImpl = (...args) => fetch(...args), now = Date.now, log = line => console.warn(line) } = {}) {
  let cache = null;
  let failure = null;

  async function fetchKeys(teamDomain) {
    const response = await fetchImpl(`https://${teamDomain}/cdn-cgi/access/certs`, { redirect: 'manual', signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
    if (!response.ok) refuse('bad status');
    const keys = new Map();
    for (const jwk of (await response.json()).keys) {
      if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
      const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e }, RSA, false, ['verify']);
      // Some runtimes turn a broken modulus into a short key instead of failing.
      if (key.algorithm.modulusLength < MIN_KEY_BITS) refuse('bad key');
      keys.set(jwk.kid, key);
    }
    return keys;
  }

  async function findKey(teamDomain, kid) {
    const age = cache?.teamDomain === teamDomain ? now() - cache.fetchedAt : Infinity;
    // Keys rotate, so an unknown one is looked up again, but made-up names must not cause a fetch each time.
    if (age > JWKS_TTL_MS || (age > JWKS_RETRY_MS && !cache.keys.has(kid))) {
      // While the keys cannot be fetched, requests must not each wait for another attempt.
      if (failure?.teamDomain === teamDomain && now() - failure.failedAt <= JWKS_RETRY_MS) refuse('signing keys are unavailable');
      let keys;
      try { keys = await fetchKeys(teamDomain); }
      catch {
        failure = { teamDomain, failedAt: now() };
        refuse('signing keys are unavailable');
      }
      cache = { teamDomain, keys, fetchedAt: now() };
      failure = null;
    }
    return cache.keys.get(kid) ?? refuse('unknown key');
  }

  // True only for a request that Access signed for an allowed address. Never throws.
  return async function hasAccess(request, env) {
    const token = request.headers.get('cf-access-jwt-assertion');
    if (!token) return false;
    try {
      const config = readConfig(env);
      if (!config) return false;
      if (!fromViewer(request)) refuse('request from another site');
      const { header, claims, signature, signed } = parse(token);
      if (header.alg !== 'RS256' || typeof header.kid !== 'string') refuse('unexpected algorithm');
      const key = await findKey(config.teamDomain, header.kid);
      if (!await crypto.subtle.verify(RSA.name, key, signature, signed)) refuse('bad signature');
      checkClaims(claims, config, now() / 1000);
      return true;
    } catch (error) {
      log(`Access sign-in refused: ${error.message}`);
      return false;
    }
  };
}
