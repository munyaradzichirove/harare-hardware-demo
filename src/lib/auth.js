/* =========================================================
   requireAdmin(request, env): the lock on every /api/admin/* route.

   Returns { admin: { email } } if the request may continue,
   or { response } with a 401/403 to send back instead.

   It is LOCKED BY DEFAULT: if Cloudflare Access isn't configured
   (ACCESS_TEAM_DOMAIN or ACCESS_AUD empty), every request is denied.

   How a request gets in:
   1) Cloudflare Access (production). Access sits in front of /api/admin/*,
      signs the visitor in, and adds a signed token (a JWT) in the
      Cf-Access-Jwt-Assertion header. We check that token ourselves too:
        - signed by our Access team's keys (https://<team>/cdn-cgi/access/certs)
        - issued by our team, "aud" equals ACCESS_AUD, not expired
        - its email is listed in ADMIN_EMAILS
   2) Local dev bypass: only if DEV_ADMIN_EMAIL is set (from .dev.vars, which
      is never deployed) AND the request is to localhost / 127.0.0.1.

   Then, for write requests (POST, PUT, PATCH, DELETE), the Origin header
   must be this site's own origin. That blocks CSRF: another website can't
   make a signed-in admin's browser change products.
   ========================================================= */

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { json } from './http.js';

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);
const SAFE_METHODS = new Set(['GET', 'HEAD']);

// The public keys for each Access team, fetched once and cached by jose
const keySets = new Map();

export async function requireAdmin(request, env) {
  const url = new URL(request.url);

  const who = await identify(request, env, url);
  if (who.response) return who;

  // CSRF protection for anything that changes data
  if (!SAFE_METHODS.has(request.method)) {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin) {
      console.warn(`Admin ${request.method} ${url.pathname} rejected: Origin ${origin || '(none)'} is not ${url.origin}`);
      return { response: json({ ok: false, error: 'Forbidden: request must come from this site.' }, 403) };
    }
  }

  return who;
}

// Works out who the admin is, or returns a 401/403 response
async function identify(request, env, url) {
  // Local dev bypass: needs BOTH the .dev.vars setting and a local hostname
  if (env.DEV_ADMIN_EMAIL && LOCAL_HOSTNAMES.has(url.hostname)) {
    return { admin: { email: String(env.DEV_ADMIN_EMAIL), dev: true } };
  }

  const teamDomain = normalizeTeamDomain(env.ACCESS_TEAM_DOMAIN);
  const audience = (env.ACCESS_AUD || '').trim();
  if (!teamDomain || !audience) {
    // Not configured yet: stay locked
    return deny(401, 'Admin access is not configured.');
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return deny(401, 'Missing Cloudflare Access token.');

  let payload;
  try {
    ({ payload } = await jwtVerify(token, getKeySet(teamDomain), {
      issuer: `https://${teamDomain}`,
      audience,
      algorithms: ['RS256'],
      requiredClaims: ['exp'], // jose rejects expired tokens; this makes sure there IS an expiry
    }));
  } catch (error) {
    // Bad signature, wrong aud/issuer, expired, or the keys couldn't be fetched.
    // Log only the reason, never the token.
    console.warn('Admin token rejected:', error?.code || error?.name || 'error');
    return deny(401, 'Invalid or expired Cloudflare Access token.');
  }

  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (!email || !adminEmails(env).has(email)) {
    console.warn('Admin access denied: email not in ADMIN_EMAILS');
    return deny(403, 'This account is not an admin.');
  }

  return { admin: { email } };
}

function deny(status, error) {
  return { response: json({ ok: false, error: status === 401 ? `Unauthorized. ${error}` : error }, status) };
}

// "myteam.cloudflareaccess.com", "https://myteam.cloudflareaccess.com/" -> "myteam.cloudflareaccess.com"
// Returns '' for anything that isn't a plain hostname, so a typo locks rather than opens.
function normalizeTeamDomain(value) {
  const domain = String(value || '').trim().replace(/^https:\/\//i, '').replace(/\/+$/, '').toLowerCase();
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : '';
}

function getKeySet(teamDomain) {
  if (!keySets.has(teamDomain)) {
    keySets.set(teamDomain, createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`)));
  }
  return keySets.get(teamDomain);
}

// ADMIN_EMAILS = "a@example.com, b@example.com" -> Set of lower-case emails
function adminEmails(env) {
  return new Set(
    String(env.ADMIN_EMAILS || '')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}
