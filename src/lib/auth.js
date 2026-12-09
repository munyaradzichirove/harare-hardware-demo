/* =========================================================
   requireAdmin(request, env): the lock on every /api/admin/* route.

   Returns { admin: { id, email, name, role, permissions } } if the request
   may continue, or { response } with a 401/403 to send back instead.

   It is LOCKED BY DEFAULT: if Cloudflare Access isn't configured
   (ACCESS_TEAM_DOMAIN or ACCESS_AUD empty), every request is denied.

   How a request gets in:
   1) Cloudflare Access (production). Access sits in front of /api/admin/*,
      signs the visitor in, and adds a signed token (a JWT) in the
      Cf-Access-Jwt-Assertion header. We check that token ourselves too:
        - signed by our Access team's keys (https://<team>/cdn-cgi/access/certs)
        - issued by our team, "aud" equals ACCESS_AUD, not expired
   2) Local dev bypass: only if DEV_ADMIN_EMAIL is set (from .dev.vars, which
      is never deployed) AND the request is to localhost / 127.0.0.1.

   Either way, the email must then belong to an ACTIVE row in the D1 users
   table, which gives the role (see src/lib/permissions.js). Not there -> 403.
   What each route needs is checked by the router, after this.

   Then, for write requests (POST, PUT, PATCH, DELETE), the Origin header
   must be this site's own origin. That blocks CSRF: another website can't
   make a signed-in admin's browser change products.
   ========================================================= */

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { json } from './http.js';
import { permissionsFor } from './permissions.js';

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1']);
const SAFE_METHODS = new Set(['GET', 'HEAD']);

// The public keys for each Access team, fetched once and cached by jose
const keySets = new Map();

export async function requireAdmin(request, env) {
  const url = new URL(request.url);

  const who = await identify(request, env, url);
  if (who.response) return who;

  // Who is this in our users table? Only active users get in.
  let user;
  try {
    user = await env.DB.prepare('SELECT id, email, name, role FROM users WHERE email = ? AND is_active = 1')
      .bind(who.email)
      .first();
  } catch (error) {
    console.error('Admin user lookup failed:', error);
    return { response: json({ ok: false, error: 'Something went wrong. Please try again.' }, 500) };
  }
  if (!user) {
    console.warn('Admin access denied: no active user for this email');
    return deny(403, 'This account does not have admin access.');
  }

  // CSRF protection for anything that changes data
  if (!SAFE_METHODS.has(request.method)) {
    const origin = request.headers.get('Origin');
    if (origin !== url.origin) {
      console.warn(`Admin ${request.method} ${url.pathname} rejected: Origin ${origin || '(none)'} is not ${url.origin}`);
      return { response: json({ ok: false, error: 'Forbidden: request must come from this site.' }, 403) };
    }
  }

  return { admin: { ...user, permissions: permissionsFor(user.role), dev: who.dev === true } };
}

// Works out the signed-in email ({ email }), or returns a 401 response
async function identify(request, env, url) {
  // Local dev bypass: needs BOTH the .dev.vars setting and a local hostname
  if (env.DEV_ADMIN_EMAIL && LOCAL_HOSTNAMES.has(url.hostname)) {
    return { email: String(env.DEV_ADMIN_EMAIL).trim().toLowerCase(), dev: true };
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
  if (!email) {
    console.warn('Admin access denied: token has no email');
    return deny(403, 'This account does not have admin access.');
  }

  return { email };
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
