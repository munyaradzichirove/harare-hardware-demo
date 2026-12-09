/* =========================================================
   Harare Hardware demo: Cloudflare Worker, the router

   Like Django's urls.py: a table of "METHOD /path" -> handler.
   Paths may use :name for a value (e.g. :id) or end in * for "anything after".
   Anything not in the table is served from the static site (env.ASSETS).

   SECURITY: every path under /api/admin/ goes through requireAdmin() FIRST,
   before any route is matched, so admin routes are locked by default
   (401 until Cloudflare Access is configured, 403 unless the email is an
   active user in D1; see src/lib/auth.js). Then every admin route must
   name the permission it needs (src/lib/permissions.js); the Worker won't
   start if one doesn't, and the request gets 403 if the role lacks it.

   Bindings and settings (wrangler.jsonc, .dev.vars, dashboard):
     env.DB            D1 database (products, users, audit_log tables)
     env.IMAGES        R2 bucket (product images)
     env.ASSETS        static files
     env.CONTACT_EMAIL send_email binding
     env.FROM_ADDRESS, env.TO_ADDRESS, env.SHOP_NAME           vars
     env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD                    vars (admin lock)
     env.TURNSTILE_SECRET  Worker secret
     env.DEV_ADMIN_EMAIL   .dev.vars only, local admin bypass
   ========================================================= */

import { requireAdmin } from './lib/auth.js';
import { json } from './lib/http.js';
import { can, ANY_ADMIN } from './lib/permissions.js';
import { listProducts } from './handlers/products.js';
import { handleContact } from './handlers/contact.js';
import { getImage } from './handlers/images.js';
import { listAllProducts, createProduct, updateProduct, deleteProduct } from './handlers/admin-products.js';
import { uploadImage } from './handlers/admin-upload.js';
import { getMe, listUsers, createUser, updateUser, deactivateUser } from './handlers/admin-users.js';
import { listAudit } from './handlers/admin-audit.js';

/* ---------- Routes ---------- */

const routes = {
  // Public
  'GET /api/products': listProducts,
  'HEAD /api/products': listProducts,
  'POST /api/contact': handleContact,
  'GET /img/*': getImage,
  'HEAD /img/*': getImage,

  // Admin: requireAdmin() has already run. Each names the permission it needs.
  'GET /api/admin/me': { handler: getMe, permission: ANY_ADMIN },
  'GET /api/admin/products': { handler: listAllProducts, permission: 'products.read' },
  'POST /api/admin/products': { handler: createProduct, permission: 'products.write' },
  'PUT /api/admin/products/:id': { handler: updateProduct, permission: 'products.write' },
  'DELETE /api/admin/products/:id': { handler: deleteProduct, permission: 'products.delete' },
  'POST /api/admin/upload': { handler: uploadImage, permission: 'images.upload' },
  'GET /api/admin/users': { handler: listUsers, permission: 'users.manage' },
  'POST /api/admin/users': { handler: createUser, permission: 'users.manage' },
  'PUT /api/admin/users/:id': { handler: updateUser, permission: 'users.manage' },
  'DELETE /api/admin/users/:id': { handler: deactivateUser, permission: 'users.manage' },
  'GET /api/admin/audit': { handler: listAudit, permission: 'users.manage' },
};

const ADMIN_PREFIX = '/api/admin/';

/* ---------- Entry point ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const isAdminPath = path === '/api/admin' || path.startsWith(ADMIN_PREFIX);

    // 0) /api/admin and /api/admin/ in a browser: go to the admin page instead.
    //    (A redirect reveals nothing, and /admin/ is itself behind Cloudflare Access.)
    if ((path === '/api/admin' || path === ADMIN_PREFIX) && (request.method === 'GET' || request.method === 'HEAD')) {
      return Response.redirect(new URL('/admin/', url).toString(), 302);
    }

    // 1) The lock: nothing under /api/admin/ runs without passing requireAdmin()
    let admin = null;
    if (isAdminPath) {
      const auth = await requireAdmin(request, env);
      if (auth.response) return auth.response;
      admin = auth.admin;
    }

    // 2) Find the route
    const matches = compiledRoutes.filter((route) => route.regex.test(path));
    if (matches.length === 0) {
      // API and image paths never get the HTML 404 page
      if (path === '/api' || path.startsWith('/api/')) return json({ ok: false, error: 'Not found.' }, 404);
      if (path === '/img' || path.startsWith('/img/')) return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      // Everything else is the static site. Unknown paths get 404.html with
      // status 404 (assets "not_found_handling" in wrangler.jsonc).
      return env.ASSETS.fetch(request);
    }

    const route = matches.find((r) => r.method === request.method);
    if (!route) return methodNotAllowed(path, matches);

    // 3) Admin routes: does this user's role have the permission?
    if (isAdminPath && !can(admin, route.permission)) {
      console.warn(`Admin ${admin.email} (${admin.role}) lacks ${route.permission} for ${request.method} ${path}`);
      return json({ ok: false, error: "Your role doesn't allow this." }, 403);
    }

    // 4) Run the handler with the :params from the path
    const params = route.regex.exec(path).groups || {};
    try {
      return await route.handler(request, env, { url, params, admin });
    } catch (error) {
      console.error(`${request.method} ${path} failed:`, error);
      return json({ ok: false, error: 'Something went wrong. Please try again.' }, 500);
    }
  },
};

/* ---------- Route matching ---------- */

// "PUT /api/admin/products/:id" -> { method: 'PUT', regex: /^\/api\/admin\/products\/(?<id>[^/]+)$/ }
const compiledRoutes = Object.entries(routes).map(([key, value]) => {
  const [method, pattern] = key.split(' ');
  const { handler, permission } = typeof value === 'function' ? { handler: value } : value;
  // Fail closed: an admin route without a permission stops the Worker from starting
  if (pattern.startsWith('/api/admin') && typeof permission !== 'string') {
    throw new Error(`Admin route "${key}" must declare a permission`);
  }
  const source = pattern
    .split('/')
    .map((part) => {
      if (part.startsWith(':')) return `(?<${part.slice(1)}>[^/]+)`;
      if (part === '*') return '.*';
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { method, handler, permission, regex: new RegExp(`^${source}$`) };
});

// The path exists but not for this method, e.g. DELETE /api/products
function methodNotAllowed(path, matches) {
  const methods = [...new Set(matches.map((r) => r.method))];
  const allow = methods.join(', ');
  const message = `Method not allowed. Use ${methods.filter((m) => m !== 'HEAD').join(' or ')}.`;
  if (path.startsWith('/api/')) return json({ ok: false, error: message }, 405, { Allow: allow });
  return new Response(message, { status: 405, headers: { Allow: allow } });
}
