/* =========================================================
   Harare Hardware demo: page behaviour
   Plain JavaScript, no libraries. Sections:
     1. Settings
     2. Data loading (getProducts)
     3. Product list: render, search, filter
     4. Enquiry form: validation and submit
     5. Header menu and footer year
     6. Start-up
   ========================================================= */

/* ---------- 1. Settings ---------- */

// Where products come from: the Worker reads them from the D1 database.
const PRODUCTS_URL = '/api/products';

// Static copy used only if the API fails (network error, error status, bad data).
// An empty list from the API is real: every product may have been deactivated.
const PRODUCTS_FALLBACK_URL = 'data/products.json';

// Where enquiries are POSTed: the Worker in src/index.js handles this path.
// Set to '' for demo mode (nothing is sent, the payload is logged instead).
const ENQUIRY_ENDPOINT = '/api/contact';

// Shown if the server gives no message of its own (e.g. network failure)
const GENERIC_SEND_ERROR = 'Sorry, your enquiry could not be sent. Please try again, or call or email us.';

// Stock at or below this number shows the "Low stock" badge
const LOW_STOCK_LIMIT = 5;

// Formats numbers as US dollars, e.g. 85 -> "$85.00"
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

// The page's current state: all products plus the active search and category
const state = {
  products: [],
  search: '',
  category: 'All',
};

/* ---------- 2. Data loading ---------- */

// The ONLY place that fetches products. Tries the API first and uses the static
// JSON file only if the API errors. An empty list is returned as-is (no fallback).
async function getProducts() {
  try {
    return await fetchProductList(PRODUCTS_URL);
  } catch (error) {
    console.warn('Products API failed; using the static fallback.', error);
  }
  return fetchProductList(PRODUCTS_FALLBACK_URL);
}

// Fetches one URL and returns its list of products. Throws if the request
// fails or the response isn't a list, so getProducts() can fall back.
async function fetchProductList(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) {
    throw new Error(`Products request failed (${response.status})`);
  }
  const data = await response.json();
  const list = Array.isArray(data) ? data : data?.products;
  if (!Array.isArray(list)) {
    throw new Error('Products response was not a list');
  }
  return list;
}

/* ---------- 3. Product list ---------- */

const grid = document.getElementById('product-grid');
const statusEl = document.getElementById('product-status');
const searchInput = document.getElementById('product-search');
const filterBox = document.getElementById('category-filters');

// Shows a message above the grid (loading / empty / error)
function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.classList.toggle('is-error', isError);
}

// Returns the badge text and CSS class for a stock number
function stockInfo(stock) {
  if (stock <= 0) return { label: 'Out of stock', className: 'badge-out' };
  if (stock <= LOW_STOCK_LIMIT) return { label: 'Low stock', className: 'badge-low' };
  return { label: 'In stock', className: 'badge-in' };
}

// Small helper: create an element with a class and text.
// Using textContent (not innerHTML) keeps API data from injecting HTML.
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Builds one product card <li>
function createProductCard(product) {
  const li = el('li', 'product-card');

  const img = el('img');
  img.src = product.image;
  img.alt = `${product.category} placeholder image for ${product.name}`;
  img.width = 320;
  img.height = 200;
  img.loading = 'lazy';

  const body = el('div', 'product-body');
  body.append(
    el('p', 'product-category', product.category),
    el('h3', 'product-name', product.name),
    el('p', 'product-desc', product.description),
    el('p', 'product-sku', `SKU: ${product.sku}`),
  );

  const stock = stockInfo(product.stock);
  const meta = el('div', 'product-meta');
  meta.append(
    el('span', 'product-price', usd.format(product.price)),
    el('span', `badge ${stock.className}`, stock.label),
  );

  // "Enquire" jumps to the form with this product filled in
  const button = el('button', 'btn btn-outline', 'Enquire');
  button.type = 'button';
  button.setAttribute('aria-label', `Enquire about ${product.name}`);
  button.addEventListener('click', () => startEnquiry(product.name));

  body.append(meta, button);
  li.append(img, body);
  return li;
}

// Returns only the products matching the search text and category
function filteredProducts() {
  const term = state.search.trim().toLowerCase();
  return state.products.filter((p) => {
    const inCategory = state.category === 'All' || p.category === state.category;
    const matches = !term
      || p.name.toLowerCase().includes(term)
      || p.description.toLowerCase().includes(term);
    return inCategory && matches;
  });
}

// Redraws the grid from the current state
function renderProducts() {
  const list = filteredProducts();
  grid.replaceChildren(...list.map(createProductCard));

  if (list.length === 0) {
    setStatus('No products match your search.');
  } else {
    setStatus(`Showing ${list.length} of ${state.products.length} products`);
  }
}

// Builds the "All" + category buttons from whatever categories are in the data
function renderCategoryFilters() {
  const categories = ['All', ...new Set(state.products.map((p) => p.category))];
  const buttons = categories.map((name) => {
    const btn = el('button', 'filter-btn', name);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(name === state.category));
    btn.addEventListener('click', () => {
      state.category = name;
      // Update which button looks selected
      filterBox.querySelectorAll('.filter-btn').forEach((b) => {
        b.setAttribute('aria-pressed', String(b === btn));
      });
      renderProducts();
    });
    return btn;
  });
  filterBox.replaceChildren(...buttons);
}

// Loads products and handles loading / error states
async function loadProducts() {
  setStatus('Loading products…');
  try {
    state.products = await getProducts();
    renderCategoryFilters();
    renderProducts();
  } catch (error) {
    console.error(error);
    grid.replaceChildren();
    setStatus('Sorry, products could not be loaded. Please refresh the page or try again later.', true);
  }
}

// Filter as the user types
searchInput.addEventListener('input', () => {
  state.search = searchInput.value;
  renderProducts();
});

/* ---------- 4. Enquiry form ---------- */

const form = document.getElementById('enquiry-form');
const typeSelect = document.getElementById('type');
const productInput = document.getElementById('product');
const quantityField = document.getElementById('quantity-field');
const quantityInput = document.getElementById('quantity');
const submitBtn = document.getElementById('submit-btn');
const formMessage = document.getElementById('form-message');

// Called by a product card's "Enquire" button
function startEnquiry(productName) {
  productInput.value = productName;
  typeSelect.value = 'Quote request';
  updateQuantityVisibility();
  document.getElementById('enquire').scrollIntoView();
  // Move focus to the first empty required field so keyboard users land in the form
  const firstEmpty = ['name', 'email', 'message']
    .map((id) => document.getElementById(id))
    .find((input) => !input.value.trim());
  (firstEmpty || quantityInput).focus({ preventScroll: true });
}

// Quantity only makes sense for quote requests
function updateQuantityVisibility() {
  const isQuote = typeSelect.value === 'Quote request';
  quantityField.hidden = !isQuote;
  if (!isQuote) {
    quantityInput.value = '';
    clearError(quantityInput);
  }
}
typeSelect.addEventListener('change', updateQuantityVisibility);

// Validation rules: each returns an error message, or '' if the value is fine
const validators = {
  name: (v) => (v.trim() ? '' : 'Please enter your full name.'),
  email: (v) => {
    if (!v.trim()) return 'Please enter your email address.';
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? '' : 'Please enter a valid email, e.g. name@example.com.';
  },
  phone: (v) => {
    if (!v.trim()) return ''; // optional
    // Ignore spaces, dashes and brackets; allow a leading + (e.g. +263 77 123 4567)
    const digits = v.replace(/[\s\-()]/g, '');
    return /^\+?\d{7,15}$/.test(digits) ? '' : 'Please enter a valid phone number, e.g. +263 77 123 4567.';
  },
  type: (v) => (v ? '' : 'Please choose an enquiry type.'),
  quantity: (v) => {
    if (quantityField.hidden || v === '') return ''; // optional / not shown
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 ? '' : 'Quantity must be a whole number of 1 or more.';
  },
  message: (v) => (v.trim().length >= 10 ? '' : 'Please enter a message of at least 10 characters.'),
};

// Show or clear the inline error under a field
function showError(input, message) {
  const field = input.closest('.field');
  field.classList.add('has-error');
  input.setAttribute('aria-invalid', 'true');
  document.getElementById(`${input.id}-error`).textContent = message;
}
function clearError(input) {
  const field = input.closest('.field');
  field.classList.remove('has-error');
  input.removeAttribute('aria-invalid');
  document.getElementById(`${input.id}-error`).textContent = '';
}

// Checks one field; returns true if valid
function validateField(input) {
  const rule = validators[input.id];
  if (!rule) return true;
  const message = rule(input.value);
  if (message) showError(input, message);
  else clearError(input);
  return !message;
}

// Checks every field; returns the first invalid input (or null)
function validateForm() {
  let firstInvalid = null;
  Object.keys(validators).forEach((id) => {
    const input = document.getElementById(id);
    if (!validateField(input) && !firstInvalid) firstInvalid = input;
  });
  return firstInvalid;
}

// Re-check a field when the user leaves it, and clear errors as they fix it
form.querySelectorAll('input, select, textarea').forEach((input) => {
  input.addEventListener('blur', () => { if (input.value) validateField(input); });
  input.addEventListener('input', () => {
    if (input.getAttribute('aria-invalid') === 'true') validateField(input);
  });
});

// Shows the success / error box under the form
function showFormMessage(text, type) {
  formMessage.textContent = text;
  formMessage.className = `form-message is-${type}`;
  formMessage.hidden = false;
}

// The Turnstile widget puts its token in a hidden input inside the form.
// Returns '' until the visitor has passed the (usually invisible) check.
function getTurnstileToken() {
  const input = form.querySelector('input[name="cf-turnstile-response"]');
  return input ? input.value : '';
}

// Shows or clears the message under the Turnstile widget
const turnstileError = document.getElementById('turnstile-error');
function setTurnstileError(text) {
  turnstileError.textContent = text;
}

// Asks Turnstile for a fresh token; each token can only be verified once
function resetTurnstile() {
  if (typeof turnstile !== 'undefined') turnstile.reset();
}

// Collects the form values into a plain object for JSON
function buildPayload() {
  const data = Object.fromEntries(new FormData(form));
  const payload = {
    name: data.name.trim(),
    email: data.email.trim(),
    phone: data.phone.trim(),
    type: data.type,
    product: data.product.trim(),
    message: data.message.trim(),
    page: window.location.href,
    submittedAt: new Date().toISOString(),
    turnstileToken: getTurnstileToken(), // checked by the Worker before anything else
  };
  if (!quantityField.hidden && data.quantity) payload.quantity = Number(data.quantity);
  return payload;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  formMessage.hidden = true;

  // 1) Validate; if anything is wrong, focus the first problem
  const firstInvalid = validateForm();
  if (firstInvalid) {
    firstInvalid.focus();
    return;
  }

  // 2) Spam check: wait for the Turnstile token before sending for real.
  //    (Demo mode sends nothing, so it doesn't need a token.)
  setTurnstileError('');
  if (ENQUIRY_ENDPOINT && !getTurnstileToken()) {
    setTurnstileError('Please wait for the verification to finish, then try again.');
    return;
  }

  const payload = buildPayload();

  // 3) Lock the button while sending
  submitBtn.disabled = true;
  submitBtn.textContent = 'Sending…';

  try {
    if (!ENQUIRY_ENDPOINT) {
      // Demo mode: nothing leaves the browser
      console.log('[Demo mode] Enquiry payload:', payload);
      showFormMessage('Thanks! This form is in demo mode, so nothing was sent. (The enquiry was logged to the browser console.)', 'success');
    } else {
      // 4) Real mode: POST JSON to the Worker
      const response = await fetch(ENQUIRY_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
      });

      // The Worker always answers with JSON: {ok:true} or {ok:false, error:"..."}.
      // If the body isn't JSON (e.g. a proxy error page), fall back to an empty object.
      const result = await response.json().catch(() => ({}));

      if (!response.ok || result.ok !== true) {
        // Show the server's friendly message and keep what the visitor typed
        showFormMessage(result.error || GENERIC_SEND_ERROR, 'error');
        return; // the finally block below still runs
      }
      showFormMessage('Thanks! Your enquiry has been sent. We will reply as soon as we can.', 'success');
    }

    // 5) Reset after success
    form.reset();
    updateQuantityVisibility();
    Object.keys(validators).forEach((id) => clearError(document.getElementById(id)));
  } catch (error) {
    // Network failure: the request never reached the Worker
    console.error(error);
    showFormMessage(GENERIC_SEND_ERROR, 'error');
  } finally {
    // Runs after success AND errors: unlock the button and get a fresh token
    submitBtn.disabled = false;
    submitBtn.textContent = 'Send enquiry';
    resetTurnstile();
    formMessage.focus();
  }
});

/* ---------- 5. Header menu and footer year ---------- */

const navToggle = document.querySelector('.nav-toggle');
const nav = document.getElementById('site-nav');

function setMenu(open) {
  navToggle.setAttribute('aria-expanded', String(open));
  nav.classList.toggle('is-open', open);
}

navToggle.addEventListener('click', () => {
  setMenu(navToggle.getAttribute('aria-expanded') !== 'true');
});

// Close the mobile menu after choosing a link, or when Escape is pressed
nav.addEventListener('click', (event) => {
  if (event.target.closest('a')) setMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && nav.classList.contains('is-open')) {
    setMenu(false);
    navToggle.focus();
  }
});

document.getElementById('year').textContent = new Date().getFullYear();

/* ---------- 6. Start-up ---------- */

document.documentElement.classList.remove('no-js'); // JS is running
loadProducts();
