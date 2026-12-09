# Harare Hardware: demo site

A one-page demo website for a fictional hardware and tools shop in Harare. It's fully static: plain HTML, CSS and vanilla JavaScript, with no framework and no build step. It's built to be hosted on **Cloudflare Pages**.

## File structure

```
harare-hardware-demo/
├── src/index.js        # Cloudflare Worker: /api/contact sends enquiry emails, serves the site otherwise
├── wrangler.jsonc      # Worker config: assets, send_email binding, vars
├── .assetsignore       # Project files that must not be published as website files
├── index.html          # The page: header, hero, products, enquiry form, contact, footer
├── css/styles.css      # All styles (mobile-first, no external fonts)
├── js/app.js           # All behaviour: product loading, search/filter, form validation and submit, mobile menu
├── data/products.json  # 12 sample products (stand-in for the future Worker API)
├── images/             # Small local SVG placeholders, one per category
├── README.md
└── .gitignore
```

## Run it locally (WSL Ubuntu)

The page loads products with `fetch()`, which browsers block for files opened directly from disk. **Opening `index.html` by double-clicking won't load products.** Run a small local web server instead:

```bash
cd ~/projects/cloudflare/harare-hardware-demo
npx serve .
```

Then open **http://localhost:3000** in your Windows browser. WSL forwards localhost to Windows automatically. Press `Ctrl+C` in the terminal to stop the server.

`npx serve` needs Node.js (`node -v`). The first run asks to download the `serve` package; answer `y`.

## Settings you'll change later

Both settings are at the top of `js/app.js`.

### `PRODUCTS_URL`

```js
const PRODUCTS_URL = '/api/products';
const PRODUCTS_FALLBACK_URL = 'data/products.json';
```

Products come from the Worker's `/api/products` route on the same site (`https://demo.obsidianxi.cloud/api/products`), which reads active products from D1. Because it's the same domain, no CORS headers are needed.

`data/products.json` is used only if the API fails (network error, error status or bad data). An empty list from the API is treated as real.

All product loading goes through one function, `getProducts()`. Each product needs `id, sku, name, category, description, price, stock, image`.

### `ENQUIRY_ENDPOINT`

```js
const ENQUIRY_ENDPOINT = '/api/contact';
```

- **Empty (demo mode):** nothing is sent. The enquiry is logged to the browser console (F12 → Console), and the page shows a "demo mode" success message.
- **Set (live mode, the current setting):** the form POSTs JSON to that URL. The Worker replies with `{"ok":true}` or `{"ok":false,"error":"..."}`, and the form shows that message. See [Enquiry emails](#enquiry-emails).

The JSON body looks like this:

```json
{
  "name": "Tendai Moyo",
  "email": "tendai@example.com",
  "phone": "+263 77 123 4567",
  "type": "Quote request",
  "product": "18V Cordless Drill Driver",
  "quantity": 2,
  "message": "Please quote for two drills with delivery to Borrowdale.",
  "page": "https://demo.obsidianxi.cloud/",
  "submittedAt": "2026-12-07T10:00:00.000Z"
}
```

`quantity` is only included for quote requests.

## Enquiry emails

The enquiry form sends real emails:

```
Form (js/app.js)  →  POST /api/contact  →  Worker (src/index.js)  →  send_email binding  →  Email Routing  →  Gmail inbox
```

1. **Browser:** `js/app.js` validates the form and POSTs it as JSON to `/api/contact`.
2. **Worker:** `src/index.js` validates it again on the server and builds a plain-text email. The visitor's address goes in `Reply-To`, so pressing Reply in Gmail answers the customer.
3. **Sending:** the Worker sends the email through the `CONTACT_EMAIL` binding. **Email Routing** on `obsidianxi.cloud` delivers it to the verified address `chirovemunyaradzi@gmail.com`.
4. **Everything else:** any other request is passed to `env.ASSETS`, which serves the static site unchanged.

The settings live in `wrangler.jsonc`:
- `vars`: `FROM_ADDRESS`, `TO_ADDRESS` and `SHOP_NAME`. These are plain settings, not secrets.
- `send_email`: the binding, which is locked to one destination address.

Things to know:
- **Deploy it as a Worker.** `wrangler.jsonc` with `main` and `assets` is a Worker project. Deploy with `npx wrangler deploy`, or create a Worker in **Workers & Pages** connected to this GitHub repo. A Pages project with no build command won't run `src/index.js`.
- **`.assetsignore`** keeps `src/`, `wrangler.jsonc`, `README.md` and other project files from being published as website files.
- **Test real sending on the deployed site.** Local tools like `npx serve` don't run the Worker, so the form shows an error there. `npx wrangler dev` runs it, but local dev may not actually deliver email.
- **Logs:** if sending fails, the error is logged. See it under the Worker's **Observability / Logs** tab in the Cloudflare dashboard.

## Spam protection (Turnstile)

The enquiry form is protected by Cloudflare Turnstile:

1. **Browser:** the widget in `index.html` gives the visitor a token. `js/app.js` sends it as `turnstileToken` with the enquiry. If there's no token yet, the form asks the visitor to wait.
2. **Worker:** `src/index.js` checks the token with Cloudflare's `siteverify` endpoint **before** validating or emailing anything. A missing token gets a 400, and a failed check gets a 403.
3. **Fresh tokens:** after each submit attempt the widget is reset, because each token can only be verified once.

Keys and settings:
- **Site key (public):** it goes in `index.html` as `data-sitekey` on the `cf-turnstile` div. Replace `PASTE_SITE_KEY_HERE` with your widget's site key.
- **Secret key (private):** it's stored as the Worker secret `TURNSTILE_SECRET`, set in the Cloudflare dashboard under the Worker's **Settings → Variables and Secrets**. It must never go in this repo, `wrangler.jsonc` or `.dev.vars`. If it's missing, the form returns a "please email us" error and the Worker logs why.
- **Widget mode** (Managed, Non-interactive or Invisible) and allowed hostnames are set in the **Turnstile** dashboard, not in code. Add `demo.obsidianxi.cloud`, plus the `*.workers.dev` hostname if you test there, to the widget's hostnames.

## Admin access and roles

The admin API (`/api/admin/*`) has two locks:

1. **Cloudflare Access** decides who may sign in at all. The Worker re-checks the Access token (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` in `wrangler.jsonc`).
2. **The `users` table in D1** decides what each signed-in person may do. The email must belong to an active user, or the request gets 403.

| Role | Can |
| --- | --- |
| `viewer` | read products |
| `editor` | viewer + create/edit products, upload images |
| `owner` | editor + hide/restore products, manage users (but never a `super_admin`) |
| `super_admin` | everything, including `features.manage` |

The permissions live in one place: `src/lib/permissions.js`. Each admin route in `src/index.js` names the permission it needs.

Endpoints: `GET /api/admin/me` (any admin user), and `GET/POST /api/admin/users`, `PUT/DELETE /api/admin/users/:id` (needs `users.manage`). DELETE only deactivates a user.

Rules: nobody can change their own role or deactivate themselves; only a `super_admin` can add, change or remove a `super_admin`; the last active `super_admin` can never be demoted or deactivated (a database trigger enforces this too).

Every product, user and image change writes a row to `audit_log`: who, what, which record, and a short JSON of the change.

> **Adding a user takes two steps.** Until Access sync is built, a new user must ALSO be added to the Cloudflare Access policy by hand (Zero Trust → Access → Applications → the admin app → Admins policy). Without that, Access stops them at its login page and the Worker never sees them.

### The admin page: `/admin`

`admin/index.html`, `admin/admin.css` and `admin/admin.js` (plain HTML/CSS/JS, like the shop). Cloudflare Access protects `/admin` too, so it only loads after sign-in. It asks `GET /api/admin/me` who you are and only shows what your role allows (the Worker still checks every request):

- **Products:** search, category filter, "Show hidden"; add/edit with image upload (JPEG/PNG/WebP, max 2 MB); Hide (soft delete) with a confirm step, and Restore.
- **Users** (`users.manage`): add, edit name/role, deactivate/reactivate.
- **Activity** (`users.manage`): the audit log from `GET /api/admin/audit?limit=50&before=<id>`, newest first.

Security headers for `/admin` (strict Content-Security-Policy, no framing, `noindex`) are in `_headers`. `workers_dev` and `preview_urls` are `false` in `wrangler.jsonc`, so the site is only served on the custom domain, where Access applies.

Local development: `DEV_ADMIN_EMAIL` in `.dev.vars` skips Access on localhost only, but that email must still be an active user in the **local** D1 database.

## Deploy to Cloudflare Pages

### 1. Push to a private GitHub repo

Create an **empty private** repository named `harare-hardware-demo` on GitHub, without a README or .gitignore. Then run:

```bash
cd ~/projects/cloudflare/harare-hardware-demo
git remote add origin git@github.com:<your-username>/harare-hardware-demo.git
git branch -M main
git push -u origin main
```

If you use HTTPS instead of SSH, the remote is `https://github.com/<your-username>/harare-hardware-demo.git`.

### 2. Create the Pages project

1. Open the Cloudflare dashboard and go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Authorise GitHub and pick the `harare-hardware-demo` repository.
3. Use these build settings:
   - **Framework preset:** None
   - **Build command:** *(leave empty)*
   - **Build output directory:** `/`
4. Click **Save and Deploy**. You'll get a `*.pages.dev` URL.

Every push to `main` redeploys automatically.

### 3. Add the custom domain

1. Open the Pages project and go to **Custom domains → Set up a custom domain**.
2. Enter `demo.obsidianxi.cloud`.
3. Because `obsidianxi.cloud` is on Cloudflare, it adds the DNS record for you. Wait for the status to show **Active**, which usually takes a few minutes.

## Notes

- There are no secrets or API keys anywhere in this repo. Keep it that way: put Worker secrets in Cloudflare, not in the code.
- The shop, prices, address, phone number and email are all fictional.
