/* =========================================================
   Harare Hardware demo: Cloudflare Worker, the router

   Like Django's urls.py: a table of "METHOD /path" -> handler.
   Paths may use :name for a value (e.g. :id) or end in * for "anything after".
   Anything not in the table is served from the static site (env.ASSETS).

   SECURITY: every path under /api/admin/ goes through requireAdmin() FIRST,
   before any route is matched, so admin routes are locked by default
   (401 until Cloudflare Access is configured; see src/lib/auth.js).

   Bindings and settings (wrangler.jsonc, .dev.vars, dashboard):
     env.DB            D1 database (products table)
     env.IMAGES        R2 bucket (product images)
     env.ASSETS        static files
     env.CONTACT_EMAIL send_email binding
     env.FROM_ADDRESS, env.TO_ADDRESS, env.SHOP_NAME           vars
     env.ACCESS_TEAM_DOMAIN, env.ACCESS_AUD, env.ADMIN_EMAILS  vars (admin lock)
     env.TURNSTILE_SECRET  Worker secret
     env.DEV_ADMIN_EMAIL   .dev.vars only, local admin bypass
   ========================================================= */

import { requireAdmin } from './lib/auth.js';
import { json } from './lib/http.js';
import { listProducts } from './handlers/products.js';
import { handleContact } from './handlers/contact.js';
import { getImage } from './handlers/images.js';
import { listAllProducts, createProduct, updateProduct, deleteProduct } from './handlers/admin-products.js';
import { uploadImage } from './handlers/admin-upload.js';

/* ---------- Routes ---------- */

const routes = {
  // Public
  'GET /api/products': listProducts,
  'HEAD /api/products': listProducts,
  'POST /api/contact': handleContact,
  'GET /img/*': getImage,
  'HEAD /img/*': getImage,

  // Admin (requireAdmin() has already run for these)
  'GET /api/admin/products': listAllProducts,
  'POST /api/admin/products': createProduct,
  'PUT /api/admin/products/:id': updateProduct,
  'DELETE /api/admin/products/:id': deleteProduct,
  'POST /api/admin/upload': uploadImage,
};

const ADMIN_PREFIX = '/api/admin/';

/* ---------- Entry point ---------- */

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const isAdminPath = path === '/api/admin' || path.startsWith(ADMIN_PREFIX);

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
      if (isAdminPath) return json({ ok: false, error: 'Not found.' }, 404);
      return env.ASSETS.fetch(request); // static site, unchanged
    }

    const route = matches.find((r) => r.method === request.method);
    if (!route) return methodNotAllowed(path, matches);

    // 3) Run the handler with the :params from the path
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
const compiledRoutes = Object.entries(routes).map(([key, handler]) => {
  const [method, pattern] = key.split(' ');
  const source = pattern
    .split('/')
    .map((part) => {
      if (part.startsWith(':')) return `(?<${part.slice(1)}>[^/]+)`;
      if (part === '*') return '.*';
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { method, handler, regex: new RegExp(`^${source}$`) };
});

// The path exists but not for this method, e.g. DELETE /api/products
function methodNotAllowed(path, matches) {
  const methods = [...new Set(matches.map((r) => r.method))];
  const allow = methods.join(', ');
  const message = `Method not allowed. Use ${methods.filter((m) => m !== 'HEAD').join(' or ')}.`;
  if (path.startsWith('/api/')) return json({ ok: false, error: message }, 405, { Allow: allow });
  return new Response(message, { status: 405, headers: { Allow: allow } });
}
