/* =========================================================
   Harare Hardware admin page

   Cloudflare Access protects /admin and /api/admin/*, so this page only
   loads after sign-in. On load it asks GET /api/admin/me who you are and
   builds the page from your permissions: anything you can't do is not shown.
   That is only for convenience: the Worker checks every request itself.

   SAFETY: data from the API (product names, emails, ...) is only ever put
   into the page with textContent / createElement (see el() below), never
   innerHTML, so a product called "<script>..." is shown as plain text.

   Writes are sent with Content-Type: application/json (or multipart for the
   image upload). The browser adds the Origin header to every POST/PUT/DELETE
   by itself; the Worker refuses writes whose Origin isn't this site.
   ========================================================= */

'use strict';

const ROLE_LABELS = { super_admin: 'Super admin', owner: 'Owner', editor: 'Editor', viewer: 'Viewer' };
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
// Same rule as the Worker: only our own image paths are ever used as <img src>
const SAFE_IMAGE = /^(\/img\/products\/|images\/)[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const ACTIVITY_PAGE = 25;
const TOAST_MS = 4000;

const state = {
  me: null,
  products: [],
  productsLoaded: false,
  users: [],
  usersLoaded: false,
  activity: [],
  activityNext: null,
  activityLoaded: false,
  editingProduct: null, // the product being edited, or null when adding
  imageValue: '',       // the image path the product will be saved with
  pendingFile: null,    // a chosen file not uploaded yet
  uploaded: null,       // { file, url } so a retry doesn't upload the same file twice
  previewUrl: null,     // blob: URL for the local preview
  editingUser: null,
};

const $ = (id) => document.getElementById(id);

/* ---------- Building elements safely ---------- */

// el('td', { className: 'x', 'data-label': 'Price' }, 'text', otherNode)
// Strings become text nodes, never HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'className') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child); // append() turns a string into a text node
  }
  return node;
}

/* ---------- Talking to the Worker ---------- */

class ApiError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields || null;
  }
}

async function api(method, path, body) {
  const options = {
    method,
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    // If the Access sign-in has expired, Access answers with a redirect to its
    // login page. Don't follow it in the background: tell the user instead.
    redirect: 'manual',
  };
  if (body instanceof FormData) {
    options.body = body; // the browser sets multipart/form-data with its boundary
  } else if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  if (response.type === 'opaqueredirect') {
    showSessionExpired();
    throw new ApiError(401, 'Your sign-in has expired. Reload the page to sign in again.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // not JSON (e.g. an error page)
  }
  if (!response.ok) {
    if (response.status === 401) showSessionExpired();
    const message = data && typeof data.error === 'string' ? data.error : `Something went wrong (${response.status}). Please try again.`;
    throw new ApiError(response.status, message, data && data.fields);
  }
  return data;
}

function can(permission) {
  return Boolean(state.me && state.me.permissions.includes(permission));
}

/* ---------- Start ---------- */

init();

async function init() {
  wireEvents();
  try {
    state.me = await api('GET', '/api/admin/me');
  } catch (error) {
    showPageError(error);
    return;
  }
  renderWhoami();
  setupTabs();
  $('page-state').hidden = true;
  openTab(tabFromHash());
}

function showPageError(error) {
  const box = $('page-state');
  box.className = 'page-state error';
  box.setAttribute('role', 'alert');
  if (error.status === 403) {
    box.replaceChildren(
      el('h1', { text: 'No admin access' }),
      el('p', { text: "You're signed in, but this account isn't an active admin user. Ask an owner to add you." }),
      el('a', { className: 'btn btn-outline', href: '/cdn-cgi/access/logout', text: 'Log out' }),
    );
  } else if (error.status === 401) {
    box.replaceChildren(
      el('h1', { text: 'Please sign in again' }),
      el('p', { text: error.message }),
      el('button', { className: 'btn btn-primary', type: 'button', onclick: () => location.reload(), text: 'Reload' }),
    );
  } else {
    box.replaceChildren(
      el('h1', { text: "Couldn't load the admin" }),
      el('p', { text: error.message }),
      el('button', { className: 'btn btn-primary', type: 'button', onclick: () => location.reload(), text: 'Try again' }),
    );
  }
}

// Shown once, at the top, if any request finds the sign-in has expired
function showSessionExpired() {
  if ($('session-expired')) return;
  const banner = el(
    'div',
    { className: 'notice', id: 'session-expired', role: 'alert' },
    el('p', { text: 'Your sign-in has expired. Reload the page to sign in again. Unsaved changes will be lost.' }),
    el('button', { className: 'btn btn-primary btn-sm', type: 'button', onclick: () => location.reload(), text: 'Reload' }),
  );
  $('main').prepend(banner);
}

function renderWhoami() {
  const role = ROLE_LABELS[state.me.role] || state.me.role;
  // textContent only: names and emails are shown as plain text
  $('whoami-name').textContent = state.me.name || state.me.email;
  $('whoami-role').textContent = role;
  $('profile-name').textContent = state.me.name || state.me.email;
  $('profile-email').textContent = state.me.email;
  $('profile-role').textContent = role;
  $('whoami').hidden = false;
}

/* ---------- Profile menu ---------- */

function setProfileMenu(open, { focusButton = false } = {}) {
  $('profile-menu').hidden = !open;
  $('profile-button').setAttribute('aria-expanded', String(open));
  if (!open && focusButton) $('profile-button').focus();
}

function wireProfileMenu() {
  $('profile-button').addEventListener('click', () => {
    setProfileMenu($('profile-menu').hidden);
  });
  // Close on a click or tap anywhere outside the menu
  document.addEventListener('click', (event) => {
    if (!$('profile-menu').hidden && !$('whoami').contains(event.target)) setProfileMenu(false);
  });
  // Close on Esc, and give focus back to the button
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('profile-menu').hidden) setProfileMenu(false, { focusButton: true });
  });
  // Close when keyboard focus leaves it (Tab past Log out)
  $('whoami').addEventListener('focusout', (event) => {
    if (event.relatedTarget && !$('whoami').contains(event.relatedTarget)) setProfileMenu(false);
  });
}

function wireEvents() {
  wireProfileMenu();
  // Close buttons and Cancel in every dialog
  for (const button of document.querySelectorAll('dialog [data-close]')) {
    button.addEventListener('click', () => button.closest('dialog').close());
  }

  // Products
  $('product-add').addEventListener('click', () => openProductForm(null));
  $('product-search').addEventListener('input', renderProducts);
  $('product-category').addEventListener('change', renderProducts);
  $('product-show-hidden').addEventListener('change', renderProducts);
  $('product-form').addEventListener('submit', saveProduct);
  $('pf-file').addEventListener('change', chooseImage);
  $('pf-image-remove').addEventListener('click', removeImage);
  $('product-dialog').addEventListener('close', clearPreview);

  // Users
  $('user-add').addEventListener('click', () => openUserForm(null));
  $('user-form').addEventListener('submit', saveUser);
  $('user-access-note-close').addEventListener('click', () => { $('user-access-note').hidden = true; });

  // Activity
  $('activity-refresh').addEventListener('click', () => loadActivity(true));
  $('activity-more').addEventListener('click', () => loadActivity(false));

  // Confirm dialog
  $('confirm-cancel').addEventListener('click', () => $('confirm-dialog').close());
}

/* ---------- Tabs ---------- */

const TABS = {
  products: () => can('products.read'),
  users: () => can('users.manage'),
  activity: () => can('users.manage'),
};

function setupTabs() {
  const tabs = [...document.querySelectorAll('.tab')];
  for (const tab of tabs) {
    tab.hidden = !TABS[tab.dataset.tab]();
    tab.addEventListener('click', () => {
      if (location.hash === `#${tab.dataset.tab}`) openTab(tab.dataset.tab);
      else location.hash = tab.dataset.tab;
    });
    // Arrow keys move between tabs (the usual keyboard pattern for tabs)
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const visible = tabs.filter((t) => !t.hidden);
      const next = visible[(visible.indexOf(tab) + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length];
      next.focus();
      next.click();
    });
  }
  $('tabs').hidden = false;
  window.addEventListener('hashchange', () => openTab(tabFromHash()));
}

function tabFromHash() {
  const name = location.hash.slice(1);
  return Object.hasOwn(TABS, name) && TABS[name]() ? name : 'products';
}

function openTab(name) {
  for (const tab of document.querySelectorAll('.tab')) {
    const selected = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of document.querySelectorAll('.panel')) {
    panel.hidden = panel.id !== `panel-${name}`;
  }
  if (name === 'products') showProductsPanel();
  if (name === 'users' && !state.usersLoaded) loadUsers();
  if (name === 'activity' && !state.activityLoaded) loadActivity(true);
}

/* ---------- Shared bits ---------- */

function showListState(container, kind, message, retry) {
  container.replaceChildren(
    el(
      'div',
      { className: `state ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      el('p', { className: kind === 'loading' ? 'loading' : null, text: message }),
      retry ? el('button', { className: 'btn btn-outline', type: 'button', onclick: retry, text: 'Try again' }) : null,
    ),
  );
}

function setBusy(button, busy, label) {
  if (busy) {
    button.dataset.label = button.textContent;
    button.textContent = label;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

function toast(message, kind = 'success') {
  const item = el('div', { className: `toast ${kind === 'error' ? 'error' : ''}`, text: message });
  $('toasts').append(item);
  setTimeout(() => item.remove(), TOAST_MS);
}

// Field errors from the Worker: { name: 'Name is required.' } -> shown under each field
function showFieldErrors(form, prefix, fields, formErrorId, message) {
  let first = null;
  const leftover = [];
  for (const [field, text] of Object.entries(fields || {})) {
    const errorEl = $(`${prefix}${field}-error`);
    if (!errorEl) {
      leftover.push(text);
      continue;
    }
    errorEl.textContent = text;
    errorEl.hidden = false;
    const wrapper = errorEl.closest('.field');
    wrapper.classList.add('has-error');
    const input = wrapper.querySelector('input:not([type="file"]), select, textarea') || wrapper.querySelector('input');
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', errorEl.id);
      first = first || input;
    }
  }
  showFormError(formErrorId, [message, ...leftover].filter(Boolean).join(' '));
  if (first && first.type !== 'file') first.focus();
}

function showFormError(id, message) {
  const box = $(id);
  box.textContent = message || '';
  box.hidden = !message;
}

function clearErrors(form, formErrorId) {
  for (const errorEl of form.querySelectorAll('.field-error')) {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }
  for (const wrapper of form.querySelectorAll('.field.has-error')) wrapper.classList.remove('has-error');
  for (const input of form.querySelectorAll('[aria-invalid]')) {
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
  showFormError(formErrorId, '');
}

// A confirm step inside the page. action() does the work; errors stay in the dialog.
function confirmAction({ title, text, okLabel, busyLabel, action }) {
  const dialog = $('confirm-dialog');
  const ok = $('confirm-ok');
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  showFormError('confirm-error', '');
  ok.textContent = okLabel;
  const fresh = ok.cloneNode(true); // drop the previous click handler
  ok.replaceWith(fresh);
  fresh.addEventListener('click', async () => {
    setBusy(fresh, true, busyLabel);
    try {
      await action();
      dialog.close();
    } catch (error) {
      showFormError('confirm-error', error.message);
    } finally {
      setBusy(fresh, false);
    }
  });
  dialog.showModal();
  $('confirm-cancel').focus(); // the safe choice has focus
}

function safeImageSrc(path) {
  if (typeof path !== 'string' || !SAFE_IMAGE.test(path) || path.includes('..')) return null;
  return path.startsWith('/') ? path : `/${path}`; // images/x.svg is relative to the site root
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/* =========================================================
   PRODUCTS
   ========================================================= */

function showProductsPanel() {
  $('product-add').hidden = !can('products.write');
  $('product-readonly').hidden = can('products.write');
  if (!state.productsLoaded) loadProducts();
}

async function loadProducts() {
  showListState($('product-list'), 'loading', 'Loading products…');
  $('product-count').textContent = '';
  try {
    state.products = await api('GET', '/api/admin/products');
    state.productsLoaded = true;
    fillCategories();
    renderProducts();
  } catch (error) {
    showListState($('product-list'), 'error', error.message, loadProducts);
  }
}

function fillCategories() {
  const categories = [...new Set(state.products.map((p) => p.category))].sort((a, b) => a.localeCompare(b));
  const select = $('product-category');
  const current = select.value;
  select.replaceChildren(
    el('option', { value: '', text: 'All categories' }),
    ...categories.map((c) => el('option', { value: c, text: c })),
  );
  select.value = categories.includes(current) ? current : '';
  $('pf-category-list').replaceChildren(...categories.map((c) => el('option', { value: c })));
}

function renderProducts() {
  if (!state.productsLoaded) return;
  const query = $('product-search').value.trim().toLowerCase();
  const category = $('product-category').value;
  const showHidden = $('product-show-hidden').checked;

  const rows = state.products.filter(
    (p) =>
      (showHidden || p.is_active === 1) &&
      (!category || p.category === category) &&
      (!query || p.name.toLowerCase().includes(query) || p.sku.toLowerCase().includes(query)),
  );
  const hiddenCount = state.products.filter((p) => p.is_active !== 1).length;
  $('product-count').textContent =
    `Showing ${rows.length} of ${state.products.length} products` +
    (hiddenCount && !showHidden ? ` (${hiddenCount} hidden)` : '');

  if (rows.length === 0) {
    showListState($('product-list'), 'empty', state.products.length ? 'No products match your search.' : 'No products yet.');
    return;
  }

  const hasActions = can('products.write') || can('products.delete');
  const table = el(
    'table',
    { className: 'data-table' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { scope: 'col', text: 'Product' }),
        el('th', { scope: 'col', text: 'Category' }),
        el('th', { scope: 'col', className: 'num', text: 'Price' }),
        el('th', { scope: 'col', className: 'num', text: 'Stock' }),
        el('th', { scope: 'col', text: 'Status' }),
        hasActions ? el('th', { scope: 'col' }, el('span', { className: 'visually-hidden', text: 'Actions' })) : null,
      ),
    ),
    el('tbody', {}, rows.map((p) => productRow(p, hasActions))),
  );
  $('product-list').replaceChildren(table);
}

function productRow(p, hasActions) {
  const active = p.is_active === 1;
  const src = safeImageSrc(p.image);
  const actions = [];
  if (can('products.write')) {
    actions.push(el('button', { className: 'btn btn-quiet btn-sm', type: 'button', onclick: () => openProductForm(p), text: 'Edit' }));
  }
  if (can('products.delete')) {
    if (active) {
      actions.push(el('button', { className: 'btn btn-quiet btn-sm danger', type: 'button', onclick: () => hideProduct(p), text: 'Hide' }));
    } else {
      actions.push(el('button', { className: 'btn btn-outline btn-sm', type: 'button', onclick: (e) => restoreProduct(p, e.currentTarget), text: 'Restore' }));
    }
  }

  return el(
    'tr',
    { className: active ? null : 'is-inactive' },
    el(
      'td',
      { className: 'cell-main' },
      el(
        'div',
        { className: 'cell-main-wrap' },
        src
          ? el('img', { className: 'thumb', src, alt: '', width: 48, height: 48, loading: 'lazy' })
          : el('span', { className: 'thumb thumb-empty', 'aria-hidden': 'true' }),
        el('div', { className: 'cell-main-text' }, el('span', { className: 'cell-title', text: p.name }), el('span', { className: 'cell-sub', text: `SKU ${p.sku}` })),
      ),
    ),
    el('td', { 'data-label': 'Category', text: p.category }),
    el('td', { 'data-label': 'Price', className: 'num price', text: usd.format(p.price) }),
    el('td', { 'data-label': 'Stock', className: 'num', text: String(p.stock) }),
    el('td', { 'data-label': 'Status' }, el('span', { className: active ? 'badge badge-ok' : 'badge badge-muted', text: active ? 'Active' : 'Hidden' })),
    hasActions ? el('td', { className: 'cell-actions' }, actions) : null,
  );
}

function openProductForm(product) {
  const form = $('product-form');
  form.reset();
  clearErrors(form, 'product-form-error');
  state.editingProduct = product;
  $('product-dialog-title').textContent = product ? 'Edit product' : 'Add product';
  $('product-save').textContent = product ? 'Save changes' : 'Add product';

  $('pf-name').value = product ? product.name : '';
  $('pf-sku').value = product ? product.sku : '';
  $('pf-category').value = product ? product.category : '';
  $('pf-description').value = product && product.description ? product.description : '';
  $('pf-price').value = product ? String(product.price) : '';
  $('pf-stock').value = product ? String(product.stock) : '';

  state.imageValue = product && product.image ? product.image : '';
  state.pendingFile = null;
  $('pf-image-field').hidden = !can('images.upload');
  updatePreview();

  $('product-dialog').showModal();
  $('pf-name').focus();
}

function chooseImage(event) {
  const file = event.target.files[0];
  event.target.value = ''; // so choosing the same file again still fires "change"
  clearImageError();
  if (!file) return;
  if (!IMAGE_TYPES.includes(file.type)) {
    showImageError('Choose a JPEG, PNG or WebP image.');
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    showImageError(`That image is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is 2 MB.`);
    return;
  }
  state.pendingFile = file;
  updatePreview();
}

function removeImage() {
  state.pendingFile = null;
  state.imageValue = '';
  clearImageError();
  updatePreview();
}

function updatePreview() {
  clearPreview();
  const box = $('pf-image-preview');
  let src = null;
  if (state.pendingFile) {
    state.previewUrl = URL.createObjectURL(state.pendingFile);
    src = state.previewUrl;
  } else {
    src = safeImageSrc(state.imageValue);
  }
  box.replaceChildren(src ? el('img', { src, alt: 'Image preview' }) : el('span', { className: 'muted', text: 'No image' }));
  $('pf-image-remove').hidden = !src;
}

function clearPreview() {
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = null;
}

function showImageError(message) {
  showFieldErrors($('product-form'), 'pf-', { image: message }, 'product-form-error', '');
}

function clearImageError() {
  const errorEl = $('pf-image-error');
  errorEl.hidden = true;
  errorEl.textContent = '';
  errorEl.closest('.field').classList.remove('has-error');
}

async function saveProduct(event) {
  event.preventDefault();
  const form = $('product-form');
  const button = $('product-save');
  const editing = state.editingProduct;
  clearErrors(form, 'product-form-error');

  setBusy(button, true, state.pendingFile ? 'Uploading image…' : 'Saving…');
  try {
    // 1) Upload a newly chosen image first (once per file, even if the save is retried)
    let image = state.imageValue;
    if (state.pendingFile) {
      if (state.uploaded && state.uploaded.file === state.pendingFile) {
        image = state.uploaded.url;
      } else {
        const data = new FormData();
        data.append('file', state.pendingFile);
        try {
          const result = await api('POST', '/api/admin/upload', data);
          state.uploaded = { file: state.pendingFile, url: result.url };
          image = result.url;
        } catch (error) {
          showFieldErrors(form, 'pf-', { image: error.message }, 'product-form-error', '');
          return;
        }
      }
      button.textContent = 'Saving…';
    }

    // 2) Save the product. The Worker validates every field.
    const payload = {
      name: $('pf-name').value,
      sku: $('pf-sku').value,
      category: $('pf-category').value,
      description: $('pf-description').value,
      price: $('pf-price').value,
      stock: $('pf-stock').value,
      image,
    };
    const saved = editing
      ? await api('PUT', `/api/admin/products/${editing.id}`, payload)
      : await api('POST', '/api/admin/products', payload);

    upsert(state.products, saved);
    state.pendingFile = null;
    fillCategories();
    renderProducts();
    $('product-dialog').close();
    toast(editing ? `Saved "${saved.name}".` : `Added "${saved.name}".`);
  } catch (error) {
    if (error.fields) showFieldErrors(form, 'pf-', error.fields, 'product-form-error', error.message);
    else showFormError('product-form-error', error.message);
  } finally {
    setBusy(button, false);
  }
}

function hideProduct(product) {
  confirmAction({
    title: 'Hide this product?',
    text: `"${product.name}" (${product.sku}) will disappear from the shop. It isn't deleted: turn on "Show hidden" to restore it.`,
    okLabel: 'Hide product',
    busyLabel: 'Hiding…',
    action: async () => {
      await api('DELETE', `/api/admin/products/${product.id}`);
      upsert(state.products, { ...product, is_active: 0 });
      renderProducts();
      toast(`"${product.name}" is hidden from the shop.`);
    },
  });
}

async function restoreProduct(product, button) {
  setBusy(button, true, 'Restoring…');
  try {
    const saved = await api('PUT', `/api/admin/products/${product.id}`, {
      name: product.name,
      sku: product.sku,
      category: product.category,
      description: product.description || '',
      price: product.price,
      stock: product.stock,
      image: product.image || '',
      is_active: true,
    });
    upsert(state.products, saved);
    renderProducts();
    toast(`"${saved.name}" is back in the shop.`);
  } catch (error) {
    setBusy(button, false);
    toast(error.message, 'error');
  }
}

function upsert(list, item) {
  const index = list.findIndex((x) => x.id === item.id);
  if (index === -1) list.push(item);
  else list[index] = item;
}

/* =========================================================
   USERS
   ========================================================= */

async function loadUsers() {
  showListState($('user-list'), 'loading', 'Loading users…');
  try {
    state.users = await api('GET', '/api/admin/users');
    state.usersLoaded = true;
    renderUsers();
  } catch (error) {
    showListState($('user-list'), 'error', error.message, loadUsers);
  }
}

// Mirrors the Worker's rules, only to decide which buttons to show
function canTouch(user) {
  return state.me.role === 'super_admin' || user.role !== 'super_admin';
}
function isMe(user) {
  return user.email === state.me.email;
}

function renderUsers() {
  if (state.users.length === 0) {
    showListState($('user-list'), 'empty', 'No users yet.');
    return;
  }
  const table = el(
    'table',
    { className: 'data-table' },
    el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { scope: 'col', text: 'User' }),
        el('th', { scope: 'col', text: 'Role' }),
        el('th', { scope: 'col', text: 'Status' }),
        el('th', { scope: 'col' }, el('span', { className: 'visually-hidden', text: 'Actions' })),
      ),
    ),
    el('tbody', {}, state.users.map(userRow)),
  );
  $('user-list').replaceChildren(table);
}

function userRow(user) {
  const active = user.is_active === 1;
  let actions;
  if (!canTouch(user)) {
    actions = [el('span', { className: 'muted', text: 'Only a super admin can change this user.' })];
  } else {
    actions = [el('button', { className: 'btn btn-quiet btn-sm', type: 'button', onclick: () => openUserForm(user), text: 'Edit' })];
    if (isMe(user)) {
      actions.push(el('span', { className: 'muted', text: "You can't deactivate yourself." }));
    } else if (active) {
      actions.push(el('button', { className: 'btn btn-quiet btn-sm danger', type: 'button', onclick: () => deactivateUser(user), text: 'Deactivate' }));
    } else {
      actions.push(el('button', { className: 'btn btn-outline btn-sm', type: 'button', onclick: (e) => reactivateUser(user, e.currentTarget), text: 'Reactivate' }));
    }
  }

  return el(
    'tr',
    { className: active ? null : 'is-inactive' },
    el(
      'td',
      { className: 'cell-main' },
      el(
        'div',
        { className: 'cell-main-wrap' },
        el(
          'div',
          { className: 'cell-main-text' },
          el('span', { className: 'cell-title' }, user.name || user.email, isMe(user) ? [' ', el('span', { className: 'badge', text: 'You' })] : null),
          el('span', { className: 'cell-sub', text: user.email }),
        ),
      ),
    ),
    el('td', { 'data-label': 'Role', text: ROLE_LABELS[user.role] || user.role }),
    el('td', { 'data-label': 'Status' }, el('span', { className: active ? 'badge badge-ok' : 'badge badge-muted', text: active ? 'Active' : 'Inactive' })),
    el('td', { className: 'cell-actions' }, actions),
  );
}

function openUserForm(user) {
  const form = $('user-form');
  form.reset();
  clearErrors(form, 'user-form-error');
  state.editingUser = user;
  $('user-dialog-title').textContent = user ? 'Edit user' : 'Add user';
  $('user-save').textContent = user ? 'Save changes' : 'Add user';

  const email = $('uf-email');
  email.value = user ? user.email : '';
  email.readOnly = Boolean(user);
  $('uf-email-hint').hidden = !user;
  $('uf-name').value = user ? user.name : '';

  // Role choices the rules allow
  const role = $('uf-role');
  for (const option of role.options) {
    const superOnly = option.value === 'super_admin' && state.me.role !== 'super_admin';
    option.disabled = superOnly;
  }
  role.value = user ? user.role : 'viewer';
  const self = Boolean(user) && isMe(user);
  role.disabled = self;
  const hint = $('uf-role-hint');
  if (self) hint.textContent = "You can't change your own role.";
  else if (state.me.role !== 'super_admin') hint.textContent = 'Only a super admin can make someone a super admin.';
  else hint.textContent = '';
  hint.hidden = !hint.textContent;

  $('user-dialog').showModal();
  (user ? $('uf-name') : email).focus();
}

async function saveUser(event) {
  event.preventDefault();
  const form = $('user-form');
  const button = $('user-save');
  const editing = state.editingUser;
  clearErrors(form, 'user-form-error');
  setBusy(button, true, 'Saving…');
  try {
    let saved;
    if (editing) {
      saved = await api('PUT', `/api/admin/users/${editing.id}`, { name: $('uf-name').value, role: $('uf-role').value });
    } else {
      saved = await api('POST', '/api/admin/users', {
        email: $('uf-email').value,
        name: $('uf-name').value,
        role: $('uf-role').value,
      });
    }
    upsert(state.users, saved);
    renderUsers();
    $('user-dialog').close();
    if (editing) {
      toast(`Saved ${saved.name || saved.email}.`);
    } else {
      toast(`Added ${saved.email}.`);
      // Until the Access sync is built, the Access policy must be updated by hand
      $('user-access-note-text').textContent = `Also add ${saved.email} to the Access policy so they can log in.`;
      $('user-access-note').hidden = false;
    }
  } catch (error) {
    if (error.fields) showFieldErrors(form, 'uf-', error.fields, 'user-form-error', error.message);
    else showFormError('user-form-error', error.message);
  } finally {
    setBusy(button, false);
  }
}

function deactivateUser(user) {
  confirmAction({
    title: 'Deactivate this user?',
    text: `${user.name || user.email} (${user.email}) won't be able to use the admin any more. You can reactivate them later. To stop them signing in at all, also remove them from the Access policy.`,
    okLabel: 'Deactivate',
    busyLabel: 'Deactivating…',
    action: async () => {
      const saved = await api('DELETE', `/api/admin/users/${user.id}`);
      upsert(state.users, saved);
      renderUsers();
      toast(`Deactivated ${saved.email}.`);
    },
  });
}

async function reactivateUser(user, button) {
  setBusy(button, true, 'Reactivating…');
  try {
    const saved = await api('PUT', `/api/admin/users/${user.id}`, { name: user.name, role: user.role, is_active: true });
    upsert(state.users, saved);
    renderUsers();
    toast(`Reactivated ${saved.email}.`);
  } catch (error) {
    setBusy(button, false);
    toast(error.message, 'error');
  }
}

/* =========================================================
   ACTIVITY
   ========================================================= */

const ACTION_LABELS = {
  'product.create': 'added product',
  'product.update': 'edited product',
  'product.delete': 'hid product',
  'user.create': 'added user',
  'user.update': 'edited user',
  'user.deactivate': 'deactivated user',
  'image.upload': 'uploaded image',
};

async function loadActivity(reset) {
  const more = $('activity-more');
  const status = $('activity-state');
  if (reset) {
    state.activity = [];
    state.activityNext = null;
    $('activity-list').replaceChildren();
    more.hidden = true;
    showListState(status, 'loading', 'Loading activity…');
  } else {
    setBusy(more, true, 'Loading…');
  }

  const params = new URLSearchParams({ limit: String(ACTIVITY_PAGE) });
  if (!reset && state.activityNext) params.set('before', String(state.activityNext));
  try {
    const page = await api('GET', `/api/admin/audit?${params}`);
    state.activityLoaded = true;
    state.activity.push(...page.entries);
    state.activityNext = page.next_before;
    $('activity-list').append(...page.entries.map(activityItem));
    status.replaceChildren();
    if (state.activity.length === 0) showListState(status, 'empty', 'No activity yet.');
    more.hidden = !page.next_before;
  } catch (error) {
    if (reset) showListState(status, 'error', error.message, () => loadActivity(true));
    else toast(error.message, 'error');
  } finally {
    if (!reset) setBusy(more, false);
  }
}

function activityItem(entry) {
  const details = entry.details && typeof entry.details === 'object' ? entry.details : {};
  const changes = details.changes && typeof details.changes === 'object' ? details.changes : null;

  let what = ACTION_LABELS[entry.action] || entry.action;
  if (entry.action === 'product.update' && changes && Array.isArray(changes.is_active)) {
    what = changes.is_active[1] ? 'restored product' : 'hid product';
  }
  if (entry.action === 'user.update' && changes && Array.isArray(changes.is_active) && changes.is_active[1]) {
    what = 'reactivated user';
  }

  const when = parseUtc(entry.created_at);
  return el(
    'li',
    {},
    el(
      'div',
      { className: 'activity-line' },
      el('span', { className: 'activity-who', text: entry.actor_email === state.me.email ? 'You' : entry.actor_email }),
      ' ', // real spaces, so screen readers don't run the words together
      el('span', { className: 'activity-what', text: what }),
      ' ',
      el('span', { text: recordLabel(entry.target, details) }),
      ' ',
      when ? el('time', { className: 'activity-when', datetime: when.toISOString(), text: `· ${when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` }) : null,
    ),
    summary(entry.action, details, changes) ? el('p', { className: 'activity-detail', text: summary(entry.action, details, changes) }) : null,
  );
}

// "product:13" -> "Cordless Drill (PT-DRL-18V)" when we know it
function recordLabel(target, details) {
  const [kind, id] = String(target || '').split(':');
  if (kind === 'product') {
    // Prefer today's name, unless the SKU recorded at the time doesn't match it
    const product = state.products.find((p) => String(p.id) === id);
    if (product && (!details.sku || details.sku === product.sku)) return `${product.name} (${product.sku})`;
    return details.name ? `${details.name} (${details.sku})` : details.sku || `#${id}`;
  }
  if (kind === 'user') {
    const user = state.users.find((u) => String(u.id) === id);
    return (user && user.email) || details.email || `#${id}`;
  }
  if (kind === 'image') return String(target).slice('image:'.length);
  return target || '';
}

function summary(action, details, changes) {
  if (changes) {
    return Object.entries(changes)
      .filter(([, pair]) => Array.isArray(pair))
      .map(([field, [before, after]]) => `${field}: ${show(action, field, before)} → ${show(action, field, after)}`)
      .join('; ');
  }
  if (action === 'product.create') return `${usd.format(details.price || 0)}, stock ${details.stock ?? 0}, ${details.category || ''}`;
  if (action === 'user.create') return `Role: ${ROLE_LABELS[details.role] || details.role}`;
  return '';
}

function show(action, field, value) {
  if (value === null || value === undefined || value === '') return 'empty';
  if (field === 'is_active') return value ? 'active' : action.startsWith('user.') ? 'inactive' : 'hidden';
  if (field === 'price' && typeof value === 'number') return usd.format(value);
  if (field === 'role') return ROLE_LABELS[value] || String(value);
  const text = String(value);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

// D1 stores "2026-12-09 13:37:02" in UTC
function parseUtc(text) {
  const date = new Date(`${String(text).replace(' ', 'T')}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}
