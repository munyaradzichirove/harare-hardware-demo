# Harare Hardware: demo site

A one-page demo website for a fictional hardware and tools shop in Harare. It's fully static: plain HTML, CSS and vanilla JavaScript, with no framework and no build step. It's built to be hosted on **Cloudflare Pages**.

## File structure

```
harare-hardware-demo/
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
const PRODUCTS_URL = 'data/products.json';
```

When the Cloudflare Worker API is ready, change it to the Worker URL:

```js
const PRODUCTS_URL = 'https://api.obsidianxi.cloud/api/products';
```

All product loading goes through one function, `getProducts()`. It accepts either a plain array or an object shaped like `{ "products": [...] }`. Each product needs `id, sku, name, category, description, price, stock, image`.

If the API is on a different domain from the site, the Worker must send CORS headers, for example `Access-Control-Allow-Origin: https://demo.obsidianxi.cloud`.

### `ENQUIRY_ENDPOINT`

```js
const ENQUIRY_ENDPOINT = '';
```

- **Empty (demo mode):** nothing is sent. The enquiry is logged to the browser console (F12 → Console), and the page shows a "demo mode" success message.
- **Set (live mode):** the form POSTs JSON to that URL, for example `'/api/contact'` or `'https://api.obsidianxi.cloud/api/contact'`. Any non-2xx response shows the error message.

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

### Cloudflare Turnstile

`index.html` has a commented placeholder, `<div id="turnstile-container">`, inside the form where the Turnstile widget goes. The **site key** is public and can go in the HTML. The **secret key** belongs only in the Worker, as a Worker secret, and never in this repo.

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
