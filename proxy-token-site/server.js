const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const crypto = require('crypto');
const { cleanAnnouncementHtml, announcementText, announcementParagraph, escapeAnnouncementText, announcementEmailHtml } = require('./public/assets/announcement-sanitize.cjs');
const { createChartHistoryHandler } = require('./public/assets/chart-proxy.cjs');
const fs = require('fs');
const net = require('net');
const path = require('path');
const tls = require('tls');
const { createCommerceStore } = require('./commerce/store.cjs');
const { createPortalStore } = require('./commerce/portal-store.cjs');
const { execFile } = require('child_process');
const requestDiagnostics = require('./commerce/request-diagnostics.cjs');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ADMIN_PASSWORD_FILE = process.env.ADMIN_PASSWORD_FILE
  || path.join(DATA_DIR, 'admin-password.env');
const STRIPE_PAYMENT_ENV_FILE = process.env.STRIPE_PAYMENT_ENV_FILE
  || path.join(DATA_DIR, 'stripe-payment.env');
const ZPAY_PAYMENT_ENV_FILE = process.env.ZPAY_PAYMENT_ENV_FILE
  || path.join(DATA_DIR, 'zpay-payment.env');

function configuredAdminPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  try {
    const stat = fs.statSync(ADMIN_PASSWORD_FILE);
    if ((stat.mode & 0o077) !== 0) return '';
    const password = fs.readFileSync(ADMIN_PASSWORD_FILE, 'utf8').trim();
    if (!password || /[\r\n]/.test(password)) return '';
    return password;
  } catch {
    // Tests retain the historical local default. Production fails closed.
    return process.env.NODE_ENV === 'test' ? 'admin123' : '';
  }
}

app.use(cors());
app.post(
  '/api/payment/stripe/webhook',
  express.raw({ type: 'application/json' }),
  asyncRoute(handleStripeWebhook)
);
app.all(
  '/api/payment/zpay/notify',
  express.urlencoded({ extended: false }),
  asyncRoute(handleZpayNotification)
);
// Announcement mail carries both UTF-8 text and HTML; keep the larger parser
// scoped to that route while enforcing per-field limits in the handler.
app.use('/api/admin/announce/send', bodyParser.json({ limit: '1mb' }));
app.use(bodyParser.json());

// Mobile UA detection — serve mobile.html for phones/tablets
app.use((req, res, next) => {
  const ua = (req.headers['user-agent'] || '').toLowerCase();
  const isMobile = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile|tablet/i.test(ua);
  if (isMobile) {
    const mobileHome = path.join(__dirname, 'public', 'mobile.html');
    const mobileDocs = path.join(__dirname, 'public', 'docs', 'mobile.html');
    if ((req.path === '/' || req.path === '/index.html') && fs.existsSync(mobileHome)) {
      return res.sendFile(mobileHome);
    }
    if ((req.path === '/docs' || req.path === '/docs/' || req.path === '/docs/index.html')
      && fs.existsSync(mobileDocs)) {
      return res.sendFile(mobileDocs);
    }
    if ((req.path === '/register' || req.path === '/register.html')
      && fs.existsSync(path.join(__dirname, 'public', 'register-mobile.html'))) {
      return res.sendFile(path.join(__dirname, 'public', 'register-mobile.html'));
    }
  }
  next();
});

// --- Research reports: Basic plan and above ---------------------------------
// The gate runs before express.static so the article text, its figures and the factor
// statistics never reach anonymous or free-plan visitors. The landing page stays public.
const researchAccess = require('./commerce/research-access.cjs');
const RESEARCH_PUBLIC_PATHS = new Set(['/reports', '/reports/', '/reports/index.html', '/reports/reports.css', '/reports/locked.html']);
const RESEARCH_PRIVATE_DIR = process.env.RESEARCH_PRIVATE_DIR || path.join(__dirname, 'private-research');

async function resolveResearchAccess(req, pathname = '') {
  const required = researchAccess.requiredPlan(pathname);
  await portalStore.flush();
  const resolved = await resolveAccountSession(req);
  if (!resolved) return { state: 'anonymous', role: null, required };
  const localUser = await findLocalAccount(resolved.session.user_id);
  const proxyUser = await findProxyAccount(resolved.session.user_id);
  if (!localUser || !proxyUser || !proxyUser.token) return { state: 'anonymous', role: null, required };
  const entitlement = subscriptionPolicy.project(proxyUser, localUser, await readPaymentOrders());
  const verdict = researchAccess.evaluate(entitlement.principal.role, process.env, pathname);
  return { state: verdict.allowed ? 'ok' : 'insufficient', role: verdict.role, required };
}

async function researchGate(req, res, next, pathname = '') {
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Cookie');
  let access;
  try {
    access = await resolveResearchAccess(req, pathname);
  } catch (error) {
    return res.status(503).json({ success: false, error: 'research_access_unavailable' });
  }
  if (access.state === 'ok') return next();
  const status = access.state === 'anonymous' ? 401 : 403;
  res.set('X-Research-Access', access.state);
  res.set('X-Research-Required-Plan', access.required);
  const asset = /\.(?:csv|png|svg|json|js|css|map)$/i.test(req.path);
  if (req.method === 'GET' && !asset && req.accepts(['html', 'json']) === 'html') {
    return res.status(status).sendFile(path.join(__dirname, 'public', 'reports', 'locked.html'));
  }
  return res.status(status).json({ success: false, error: `research_access_${access.state}` });
}

app.get('/api/research/access', asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  let access;
  const target = typeof req.query.path === 'string' && req.query.path.startsWith('/reports/') ? req.query.path : '';
  try { access = await resolveResearchAccess(req, target); } catch (error) { access = { state: 'unknown', role: null, required: researchAccess.requiredPlan(target) }; }
  res.json({ state: access.state, allowed: access.state === 'ok', plan: access.state === 'ok' || access.state === 'insufficient' ? access.role : null,
    required: access.required });
}));
app.use(asyncRoute((req, res, next) => {
  let pathname;
  try { pathname = path.posix.normalize(decodeURIComponent(req.path).replace(/\\/g, '/')); }
  catch (_) { return res.sendStatus(400); }
  if (pathname.startsWith('/reports/') && !RESEARCH_PUBLIC_PATHS.has(pathname)) {
    return researchGate(req, res, next, pathname);
  }
  return next();
}));
// Generated statistics live outside Git and outside public/; serve them only behind the gate.
app.use('/reports/factor-stats/data', require('./commerce/factor-site.cjs').createFactorDataHandler('/app/factor-site'));
app.use('/reports/factor-stats/data', express.static(path.join(RESEARCH_PRIVATE_DIR, 'factor-stats', 'data'), {
  index: false, fallthrough: false, maxAge: 0, setHeaders: res => res.setHeader('Cache-Control', 'private, no-store')
}));

// WorldQuant simulation data is generated in OpenAlice and baked into the image outside public/ and Git.
app.use('/reports/wq-simulation/data', express.static(process.env.WQ_SIMULATION_DATA_DIR || path.join(__dirname, 'wq-simulation-data'), {
  index: false, fallthrough: false, maxAge: 0, setHeaders: res => res.setHeader('Cache-Control', 'private, no-store')
}));

app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/chart/bars', createChartHistoryHandler());

// Clean URL routes (no .html suffix needed)
app.get('/updates', (req, res) => res.sendFile(path.join(__dirname, 'public', 'updates.html')));
app.get('/register', (req, res) => res.sendFile(path.join(__dirname, 'public', 'register.html')));
app.get('/account', (req, res) => res.sendFile(path.join(__dirname, 'public', 'account.html')));
app.get('/checkout', (req, res) => res.sendFile(path.join(__dirname, 'public', 'checkout.html')));
app.get('/reports/factor-stats', (req, res) => res.redirect(301, '/reports/factor-stats/'));
app.get('/research-data', (req, res) => res.sendFile(path.join(__dirname, 'public', 'research-data.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// --- Data paths (overridable for tests via env) ---
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const PENDING_FILE = path.join(DATA_DIR, 'pending.json');
const BULK_ORDERS_FILE = path.join(DATA_DIR, 'bulk-orders.json');
const PAYMENT_ORDERS_FILE = path.join(DATA_DIR, 'payment-orders.json');
const commerceStore = createCommerceStore({
  read: () => readJSON(PAYMENT_ORDERS_FILE, []),
  write: orders => writeJSONAtomic(PAYMENT_ORDERS_FILE, orders)
});

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve().then(() => handler(req, res, next)).catch(next);
}

function identityRoute(handler) {
  return asyncRoute(async (req, res) => {
    let reply;
    const json = res.json;
    const send = res.send;
    const rejected = new Error('Identity request rejected');
    res.json = value => { reply = { kind: 'json', value }; return res; };
    res.send = value => { reply = { kind: 'send', value }; return res; };
    try {
      await portalStore.mutate(async () => {
        await handler(req, res);
        if (reply && res.statusCode >= 400) throw rejected;
      });
    } catch (error) {
      if (error !== rejected) throw error;
    } finally {
      res.json = json;
      res.send = send;
    }
    if (reply) return (reply.kind === 'json' ? json : send).call(res, reply.value);
  });
}
const PRODUCT_FEEDBACK_FILE = path.join(DATA_DIR, 'product-update-feedback.json');
const PRODUCT_UPDATES_FILE = path.join(DATA_DIR, 'product-updates.json');
const EMAIL_VERIFICATION_FILE = path.join(DATA_DIR, 'email-verifications.json');
const EMAIL_TEMPLATE_FILE = path.join(DATA_DIR, 'email-template.json');
const EMAIL_ENV_FILE = process.env.EMAIL_ENV_FILE || path.join(DATA_DIR, 'email.env');

const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const EMAIL_CODE_RESEND_COOLDOWN_MS = Number(process.env.EMAIL_CODE_RESEND_COOLDOWN_MS || 60 * 1000);
const EMAIL_CODE_MAX_ATTEMPTS = 5;
const EMAIL_CODE_SEND_WINDOW_MS = 60 * 60 * 1000;
const EMAIL_CODE_SEND_MAX = 5;

function readPrivateEnvFile(filepath) {
  try {
    const stat = fs.statSync(filepath);
    if ((stat.mode & 0o077) !== 0) return {};
    const values = {};
    for (const rawLine of fs.readFileSync(filepath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const separator = line.indexOf('=');
      if (separator <= 0) continue;
      const key = line.slice(0, separator).trim();
      let value = line.slice(separator + 1).trim();
      if (value.length >= 2
        && ((value.startsWith('"') && value.endsWith('"'))
          || (value.startsWith("'") && value.endsWith("'")))) {
        value = value.slice(1, -1);
      }
      values[key] = value;
    }
    return values;
  } catch {
    return {};
  }
}

const EMAIL_TEMPLATE_PLACEHOLDERS = ['code', 'email', 'expires_minutes', 'site_name'];
const verificationSendAttempts = new Map();
const testVerificationEmails = [];

function currentEmailConfig() {
  const announceEnvFile = process.env.ANNOUNCE_SMTP_ENV_FILE
    || path.join(DATA_DIR, 'announce-smtp.env');
  return {
    ...readPrivateEnvFile(EMAIL_ENV_FILE),
    ...readPrivateEnvFile(announceEnvFile),
    ...process.env
  };
}

function emailSetting(name) {
  return String(currentEmailConfig()[name] || '').trim();
}

const EMAIL_HTML_OPEN = '<div style="font-family:Arial,sans-serif;line-height:1.7;color:#25211d">';
const EMAIL_HTML_FOOTER = [
  '<hr style="border:0;border-top:1px solid #e0e0e0;margin:24px 0 16px" />',
  '<p style="font-size:12px;color:#888888;line-height:1.6;margin:0">',
  '  <strong>Leandata Technologies Ltd.</strong><br />',
  '  700 W Georgia St, Vancouver, BC V7Y 1B6, Canada<br />',
  '  <a href="https://leandata.uk" style="color:#176b72;text-decoration:none">https://leandata.uk</a>',
  '</p>'
].join('');

const DEFAULT_EMAIL_TEMPLATE = {
  subject: '{{site_name}} 邮箱验证码',
  text: [
    '您好，',
    '',
    '您正在注册 {{site_name}}。',
    '您的邮箱验证码是：{{code}}',
    '',
    '验证码在 {{expires_minutes}} 分钟内有效。',
    '如果不是您本人操作，请忽略此邮件。',
    '',
    '---',
    'Leandata Technologies Ltd.',
    '700 W Georgia St, Vancouver, BC V7Y 1B6, Canada',
    'https://leandata.uk'
  ].join('\n'),
  html: [
    EMAIL_HTML_OPEN,
    '<p>您好，</p>',
    '<p>您正在注册 {{site_name}}。</p>',
    '<p>您的邮箱验证码是：</p>',
    '<p style="font-size:32px;font-weight:700;letter-spacing:0.28em;color:#176b72">{{code}}</p>',
    '<p>验证码在 {{expires_minutes}} 分钟内有效。如果不是您本人操作，请忽略此邮件。</p>',
    EMAIL_HTML_FOOTER,
    '</div>'
  ].join('')
};

const CLOUD_HOST_LABEL = process.env.CLOUD_HOST_LABEL || 'Aliyun';
const IS_CLOUD_HOST = fs.existsSync('/srv/leandata') || fs.existsSync('/mnt/leandata-v2') || fs.existsSync('/home/opc');

const PROXY_USERS_FILE = process.env.PROXY_USERS_FILE
  || path.join(__dirname, 'remote_proxy', 'users.json');

const portalPaths = { accounts: USERS_FILE, pending: PENDING_FILE, bulk_orders: BULK_ORDERS_FILE, registry: PROXY_USERS_FILE };
const portalStore = createPortalStore({
  pool: commerceStore.pool,
  read: (name, fallback) => readJSON(portalPaths[name], fallback),
  write: async (name, value) => name === 'registry' ? (await publishProxyUsersFile(value)) : writeJSONAtomic(portalPaths[name], value),
  project: async (name, value) => {
    if (require('util').isDeepStrictEqual(readJSON(portalPaths[name], null), value)) return;
    if (name === 'registry') (await publishProxyUsersFile(value));
    else {
      const stat = fs.existsSync(portalPaths[name]) ? fs.statSync(portalPaths[name]) : null;
      writeJSONAtomic(portalPaths[name], value, stat ? { gid: stat.gid, mode: stat.mode & 0o777 } : null);
    }
    if (!require('util').isDeepStrictEqual(readJSON(portalPaths[name], null), value)) throw new Error('Portal projection readback failed');
  }
});
commerceStore.sharedClient = () => portalStore.scope.getStore()?.client;
async function readPortalJSON(file) {
  const name = Object.keys(portalPaths).find(name => portalPaths[name] === file);
  return portalStore.read(name);
}
async function writePortalJSON(file, value) {
  const name = Object.keys(portalPaths).find(name => portalPaths[name] === file);
  return portalStore.write(name, value);
}
async function writeProxyUsersFile(value) { return portalStore.write('registry', value); }

// --- Legacy remote sync config. Aliyun v2 keeps users.json local and shared by mount. ---
const EC2_HOST = process.env.EC2_HOST || 'ec2-user@52.37.182.24';
const EC2_USERS_PATH = process.env.EC2_USERS_PATH || '/home/ec2-user/cloud-proxy/users.json';
const EC2_SSH_KEY = process.env.EC2_SSH_KEY
  || (IS_CLOUD_HOST && fs.existsSync('/tmp/ec2_ed25519.pem') ? '/tmp/ec2_ed25519.pem'
    : IS_CLOUD_HOST && fs.existsSync('/home/opc/.ssh/ec2_ed25519.pem') ? '/home/opc/.ssh/ec2_ed25519.pem'
    : '/home/kai/.ssh/id_ed25519');

// --- Startup guard: warn if configuration paths mismatch current environment ---
(function startupPathGuard() {
  if (IS_CLOUD_HOST) {
    const expectedProxy = path.join(__dirname, 'remote_proxy', 'users.json');
    if (PROXY_USERS_FILE !== expectedProxy) {
      console.error(`\n⚠️  [GUARD] PROXY_USERS_FILE = "${PROXY_USERS_FILE}"`);
      console.error(`   Expected on ${CLOUD_HOST_LABEL}: "${expectedProxy}"`);
      console.error(`   This will cause users to be lost from the proxy registry!`);
      console.error(`   Fix: set PROXY_USERS_FILE env or ensure the path exists.\n`);
    }
    if (process.env.BYPASS_SYNC !== 'true' && !EC2_SSH_KEY.includes('ec2_ed25519') && !EC2_SSH_KEY.includes('oracle_key')) {
      console.error(`\n⚠️  [GUARD] EC2_SSH_KEY = "${EC2_SSH_KEY}"`);
      console.error(`   Legacy remote sync may fail with wrong key!\n`);
    }
  }
})();

// --- Service tier definitions ---
// Tiers control endpoint/channel permissions. Current runtime capacity limits
// are documented separately and must not be presented as tier entitlements.
const { catalog: PRODUCT_CATALOG, catalogSHA256: PRODUCT_CATALOG_SHA256,
  buildPaymentBundles, resolvePermissions, publicCatalog, resolveEffectivePermissions } = require('./commerce/product-catalog.cjs');
const TIERS = { ...PRODUCT_CATALOG.legacy_tiers, ...PRODUCT_CATALOG.tiers };
const subscriptionPolicy = require('./commerce/subscription-policy.cjs');
const PAYMENT_METHOD_IDS = new Set(['alipay', 'wechat_pay', 'stripe_card']);
const PAYMENT_DURATION_MONTHS = PRODUCT_CATALOG.duration_months;
const PAYMENT_MONTHLY_PRICES_CNY_FEN = PRODUCT_CATALOG.monthly_prices_cny_minor;
const STRIPE_MONTHLY_PRICES_USD_MINOR = PRODUCT_CATALOG.monthly_prices_usd_minor;

// --- USD->CAD rate for card pricing -----------------------------------------
// Source: free open exchange-rate API (no key), cached in memory with a TTL.
// Ops may pin a rate via USD_CAD_RATE_OVERRIDE (tests / incident freeze).
// When the live fetch fails, the last-known-good cached rate is reused; only
// when nothing was ever fetched do we fall back to USD_CAD_FALLBACK_RATE
// (default 1.2, which reproduces the pre-dynamic CAD table).
const FX_USD_CAD_SOURCE_URL = 'https://open.er-api.com/v6/latest/USD';
const FX_USD_CAD_CACHE_TTL_MS = Number(process.env.FX_CACHE_TTL_MS) > 0
  ? Number(process.env.FX_CACHE_TTL_MS)
  : 12 * 60 * 60 * 1000;
const FX_USD_CAD_FETCH_TIMEOUT_MS = 8000;
let fxUsdCadCache = null; // { rate, fetchedAt, source }

function fxFallbackRate() {
  const override = Number(process.env.USD_CAD_FALLBACK_RATE);
  return Number.isFinite(override) && override > 0 ? override : 1.2;
}

function fxOverrideRate() {
  const override = Number(process.env.USD_CAD_RATE_OVERRIDE);
  return Number.isFinite(override) && override > 0 ? override : null;
}

async function fetchLiveUsdToCadRate() {
  const response = await fetch(FX_USD_CAD_SOURCE_URL, {
    signal: AbortSignal.timeout(FX_USD_CAD_FETCH_TIMEOUT_MS),
    headers: { 'User-Agent': 'Leandata-Checkout/1.0' }
  });
  if (!response.ok) throw new Error(`FX source returned HTTP ${response.status}.`);
  const payload = await response.json();
  const rate = Number(payload?.rates?.CAD);
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('FX source returned an invalid CAD rate.');
  return rate;
}

// Resolves the current USD->CAD rate. Never throws: always returns a usable
// rate and reports where it came from via `source`.
async function getUsdToCadRate() {
  const override = fxOverrideRate();
  if (override !== null) {
    return { rate: override, asOf: new Date().toISOString(), source: 'override', live: false };
  }
  const now = Date.now();
  if (fxUsdCadCache && (now - fxUsdCadCache.fetchedAt) < FX_USD_CAD_CACHE_TTL_MS) {
    return { rate: fxUsdCadCache.rate, asOf: new Date(fxUsdCadCache.fetchedAt).toISOString(), source: fxUsdCadCache.source, live: fxUsdCadCache.source.startsWith('live'), cached: true };
  }
  try {
    const rate = await fetchLiveUsdToCadRate();
    fxUsdCadCache = { rate, fetchedAt: now, source: 'live:open.er-api.com' };
    return { rate, asOf: new Date(now).toISOString(), source: 'live:open.er-api.com', live: true };
  } catch {
    if (fxUsdCadCache) {
      return { rate: fxUsdCadCache.rate, asOf: new Date(fxUsdCadCache.fetchedAt).toISOString(), source: `${fxUsdCadCache.source}+stale`, live: false, cached: true, stale: true };
    }
    return { rate: fxFallbackRate(), asOf: new Date(now).toISOString(), source: 'fallback', live: false, fallback: true };
  }
}

// Synchronous snapshot for contexts that cannot await a refresh (uses the
// cached/override/fallback rate without network I/O).
function peekUsdToCadRate() {
  const override = fxOverrideRate();
  if (override !== null) {
    return { rate: override, asOf: new Date().toISOString(), source: 'override', live: false };
  }
  if (fxUsdCadCache) {
    return { rate: fxUsdCadCache.rate, asOf: new Date(fxUsdCadCache.fetchedAt).toISOString(), source: fxUsdCadCache.source, live: fxUsdCadCache.source.startsWith('live'), cached: true };
  }
  const now = new Date().toISOString();
  return { rate: fxFallbackRate(), asOf: now, source: 'fallback', live: false, fallback: true };
}

function cadMonthlyFromUsd(usdMinor, rate) {
  return Math.round(Number(usdMinor) * Number(rate));
}

// Resolved {CAD,USD} monthly table for one tier at a given USD->CAD rate.
function stripeMonthlyPricesForRate(tier, rate) {
  const usd = STRIPE_MONTHLY_PRICES_USD_MINOR[tier];
  if (!Number.isSafeInteger(usd)) return {};
  return { CAD: cadMonthlyFromUsd(usd, rate), USD: usd };
}

const PAYMENT_PLAN_DETAILS = PRODUCT_CATALOG.plan_details;

const PAYMENT_BUNDLES = buildPaymentBundles();

// Research products are priced independently of market-data subscriptions.
// Free access uses the existing active token; it never changes account entitlements.
const RESEARCH_PRODUCTS = Object.freeze({
  'spectral-tick-flow': Object.freeze({
    id: 'spectral-tick-flow',
    name: 'Spectral Tick-Flow Signal',
    status: 'free',
    amount_minor: 0,
    currency: 'CNY',
    payment_required: false,
    authentication_required: true,
    docs_url: '/docs/market/research-signals/',
    endpoints: ['/v1/signals/spectral-tick-flow', '/v1/signals/spectral-tick-flow/coverage']
  }),
  // CN archive data as a paid research product. Purchase and automatic
  // fulfillment reuse the market-data checkout flow (China plan bundles);
  // this catalog entry only advertises it with a fixed monthly price.
  'cn-data': Object.freeze({
    id: 'cn-data',
    name: 'CN Data 中国数据',
    status: 'live',
    amount_minor: PAYMENT_MONTHLY_PRICES_CNY_FEN.china,
    currency: 'CNY',
    payment_required: true,
    authentication_required: true,
    docs_url: '/docs/market/cn/',
    endpoints: ['/v1/cn', '/v1/cn/*'],
    checkout_hint: '/checkout?tier=china'
  })
});

app.get('/api/product-catalog', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, ...publicCatalog() });
});

app.get('/api/research-data/products', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, products: Object.values(RESEARCH_PRODUCTS) });
});

app.post('/api/research-data/checkout', asyncRoute(requireAccount), (req, res) => {
  res.set('Cache-Control', 'no-store');
  const productId = req.body?.product_id;
  const product = typeof productId === 'string' && Object.hasOwn(RESEARCH_PRODUCTS, productId)
    ? RESEARCH_PRODUCTS[productId] : null;
  if (!product) {
    return res.status(400).json({ success: false, code: 'unknown_product' });
  }
  const expiry = req.account.proxyUser.expires_at;
  if (!subscriptionPolicy.isActive(req.account.proxyUser)) {
    return res.status(403).json({ success: false, code: 'token_expired' });
  }
  // Fail closed if a future product needs payment: do not fulfill it through this path.
  if (product.status !== 'free' || product.amount_minor !== 0 || product.payment_required) {
    return res.status(409).json({ success: false, code: 'payment_required' });
  }
  return res.json({
    success: true,
    status: 'free_access',
    product,
    amount_minor: product.amount_minor,
    currency: product.currency,
    payment_required: false,
    token_url: '/account',
    expires_at: expiry || null
  });
});

// --- In-memory admin sessions and rate limiting maps ---
const adminSessions = new Map();
const ADMIN_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
const ADMIN_ABSOLUTE_TIMEOUT_MS = 8 * 60 * 60 * 1000;
const MAX_ADMIN_SESSIONS = 500;

const adminLoginIpAttempts = new Map();
let adminLoginGlobalAttempts = [];
const ADMIN_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ADMIN_LOGIN_IP_MAX = 5;
const ADMIN_LOGIN_GLOBAL_MAX = 50;

const accountLoginAttempts = new Map();
const accountLoginCodeSendAttempts = new Map();
const accountLoginChallenges = new Map();
const paymentFulfillmentLocks = new Map();
const productFeedbackAttempts = new Map();
const testAccountLoginEmails = [];

const ACCOUNT_SESSION_COOKIE = 'leandata_account_session';
const ACCOUNT_SESSION_TTL_MS = Math.max(
  15 * 60 * 1000,
  Math.min(Number(process.env.ACCOUNT_SESSION_TTL_MS) || 8 * 60 * 60 * 1000, 7 * 24 * 60 * 60 * 1000)
);
// "Keep me signed in": a remembered session lives up to 30 days (cap 90). The mode is carried by the
// session id prefix, so it needs no schema change and cannot be upgraded without the secret itself.
const ACCOUNT_REMEMBER_TTL_MS = Math.max(
  ACCOUNT_SESSION_TTL_MS,
  Math.min(Number(process.env.ACCOUNT_REMEMBER_TTL_MS) || 30 * 24 * 60 * 60 * 1000, 90 * 24 * 60 * 60 * 1000)
);
const ACCOUNT_LOGIN_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LOGIN_IP_MAX_ATTEMPTS = 10;
const ACCOUNT_LOGIN_ACCOUNT_MAX_ATTEMPTS = 8;

const ACCOUNT_LOGIN_CODE_WINDOW_MS = 15 * 60 * 1000;
const ACCOUNT_LOGIN_CODE_IP_MAX = 10;
const ACCOUNT_LOGIN_CODE_ACCOUNT_MAX = 5;
const ACCOUNT_LOGIN_CODE_COOLDOWN_MS = 60 * 1000;
const ACCOUNT_LOGIN_CODE_TTL_MS = 10 * 60 * 1000;
const ACCOUNT_LOGIN_CODE_MAX_ATTEMPTS = 5;

// --- Helpers ---
// Serialize admin user mutations without letting one failure poison the queue.
function withUsersLock(action) {
  return portalStore.mutate(action);
}

function readJSON(filepath, fallback = []) {
  try {
    return JSON.parse(fs.readFileSync(filepath, 'utf8'));
  } catch { return fallback; }
}

function writeJSON(filepath, data) {
  fs.writeFileSync(filepath, JSON.stringify(data, null, 2));
}

function writeJSONAtomic(filepath, data, metadata = null) {
  fs.mkdirSync(path.dirname(filepath), { recursive: true });
  const temporaryPath = `${filepath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    const descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
    try {
      if (metadata?.gid !== undefined) fs.fchownSync(descriptor, -1, metadata.gid);
      if (metadata?.mode !== undefined) fs.fchmodSync(descriptor, metadata.mode);
      fs.writeFileSync(descriptor, JSON.stringify(data, null, 2));
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporaryPath, filepath);
  } catch (error) {
    try {
      if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
    } catch (_) {}
    throw error;
  }
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(value) {
  return value.length >= 3
    && value.length <= 254
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function verificationCodeHash(challengeId, code) {
  const secret = emailSetting('EMAIL_VERIFY_SECRET');
  if (!secret) throw new Error('EMAIL_VERIFY_SECRET is not configured');
  return crypto
    .createHmac('sha256', secret)
    .update(`${challengeId}:${code}`, 'utf8')
    .digest('hex');
}

const EPHEMERAL_LOGIN_HMAC_SECRET = crypto.randomBytes(32).toString('hex');

function getLoginHmacSecret() {
  return emailSetting('EMAIL_VERIFY_SECRET') || EPHEMERAL_LOGIN_HMAC_SECRET;
}

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function getTrustedProxyIps() {
  const envVal = process.env.TRUSTED_PROXY_IPS || '';
  const ips = new Set();
  for (const part of envVal.split(',')) {
    const trimmed = part.trim();
    if (trimmed && net.isIP(trimmed)) {
      ips.add(trimmed);
    }
  }
  return ips;
}

function normalizeIp(ip) {
  if (!ip || typeof ip !== 'string') return '';
  const trimmed = ip.trim();
  if (trimmed.startsWith('::ffff:')) {
    const v4 = trimmed.slice(7);
    if (net.isIP(v4) === 4) return v4;
  }
  return net.isIP(trimmed) ? trimmed : '';
}

function getClientIp(req) {
  const rawPeer = req.socket?.remoteAddress || '';
  const peer = normalizeIp(rawPeer);
  const trustedProxies = getTrustedProxyIps();
  const isTrustedPeer = isLoopbackIp(peer) || (peer && trustedProxies.has(peer));

  if (isTrustedPeer && req.headers['x-forwarded-for']) {
    const raw = String(req.headers['x-forwarded-for']);
    const parts = raw.split(',').map(s => s.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    const normalizedLast = normalizeIp(last);
    if (normalizedLast) {
      return normalizedLast;
    }
  }
  return peer || 'unknown';
}

const OVERFLOW_BUCKET_KEY = '__overflow__';

function pruneMapEntries(map, windowMs) {
  const now = Date.now();
  for (const [key, value] of map.entries()) {
    if (Array.isArray(value)) {
      const remaining = value.filter(ts => now - ts < windowMs);
      if (remaining.length === 0 && key !== OVERFLOW_BUCKET_KEY) map.delete(key);
      else map.set(key, remaining);
    } else if (value && typeof value === 'object') {
      const exp = typeof value.expires_at === 'number'
        ? value.expires_at
        : (value.expires_at ? new Date(value.expires_at).getTime() : null);
      if (exp && now > exp) map.delete(key);
    }
  }
}

function getBoundedAttempts(map, key, windowMs, maxKeys = 2000) {
  const now = Date.now();
  const existing = map.get(key);
  if (existing) {
    const recent = existing.filter(ts => now - ts < windowMs);
    map.set(key, recent);
    return recent;
  }
  if (map.size >= maxKeys - (map.has(OVERFLOW_BUCKET_KEY) ? 0 : 1)) {
    const overflow = map.get(OVERFLOW_BUCKET_KEY) || [];
    const recentOverflow = overflow.filter(ts => now - ts < windowMs);
    map.set(OVERFLOW_BUCKET_KEY, recentOverflow);
    return recentOverflow;
  }
  return [];
}

function recordBoundedAttempt(map, key, windowMs, maxKeys = 2000) {
  const now = Date.now();
  let targetKey = key;
  if (!map.has(key)) {
    pruneMapEntries(map, windowMs);
    if (!map.has(key) && map.size >= maxKeys - (map.has(OVERFLOW_BUCKET_KEY) ? 0 : 1)) {
      targetKey = OVERFLOW_BUCKET_KEY;
    }
  }
  const existing = (map.get(targetKey) || []).filter(ts => now - ts < windowMs);
  existing.push(now);
  map.set(targetKey, existing);
}

function loginChallengeCodeHash(challengeId, purpose, accountId, code) {
  const secret = getLoginHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`${challengeId}:${purpose}:${accountId}:${code}`, 'utf8')
    .digest('hex');
}

function cleanLoginChallenges() {
  const now = Date.now();
  for (const [id, challenge] of accountLoginChallenges.entries()) {
    if (now > challenge.expires_at || challenge.consumed || challenge.attempts >= challenge.max_attempts) {
      accountLoginChallenges.delete(id);
    }
  }
}

function verifyAccountOtpChallenge(challengeId, accountId, otpCode, purpose = 'account_login') {
  if (!challengeId || !otpCode) {
    return { ok: false, error: 'missing_challenge', message: '缺少验证码 ID 或验证码。' };
  }
  cleanLoginChallenges();
  const challenge = accountLoginChallenges.get(challengeId);
  if (!challenge) {
    return { ok: false, error: 'invalid_or_expired', message: '验证码无效或已过期，请重新获取。' };
  }
  if (challenge.consumed) {
    return { ok: false, error: 'already_consumed', message: '验证码已使用，请重新获取。' };
  }
  if (challenge.account_id !== accountId) {
    return { ok: false, error: 'account_mismatch', message: '验证码与当前账户不匹配。' };
  }
  if (challenge.purpose !== purpose) {
    return { ok: false, error: 'purpose_mismatch', message: '验证码用途不匹配。' };
  }
  if (Date.now() > challenge.expires_at) {
    accountLoginChallenges.delete(challengeId);
    return { ok: false, error: 'expired', message: '验证码已过期，请重新获取。' };
  }

  challenge.attempts = Number(challenge.attempts || 0) + 1;
  if (challenge.attempts > challenge.max_attempts) {
    accountLoginChallenges.delete(challengeId);
    return { ok: false, error: 'too_many_attempts', message: '验证码尝试次数过多，请重新获取。' };
  }

  const expectedHash = loginChallengeCodeHash(challengeId, challenge.purpose, challenge.account_id, String(otpCode).trim());
  if (!safeEqual(challenge.code_hash, expectedHash)) {
    if (challenge.attempts >= challenge.max_attempts) {
      accountLoginChallenges.delete(challengeId);
      return { ok: false, error: 'too_many_attempts', message: '验证码错误次数过多，请重新获取。' };
    }
    return { ok: false, error: 'invalid_code', message: '验证码错误，请重试。' };
  }

  challenge.consumed = true;
  accountLoginChallenges.delete(challengeId);
  return { ok: true };
}

async function verifyAccountOwnershipProof(req, accountId, existingToken = null) {
  const session = (await resolveAccountSession(req));
  if (session && session.session.user_id === accountId) {
    return { ok: true, method: 'session' };
  }

  const callerToken = req.body?.token || req.headers['x-account-token'];
  if (callerToken && existingToken && safeEqual(callerToken, existingToken)) {
    return { ok: true, method: 'token' };
  }

  const challengeId = req.body?.challenge_id || req.body?.verification_id;
  const otpCode = req.body?.code || req.body?.verification_code;
  if (challengeId || otpCode) {
    const verified = verifyAccountOtpChallenge(challengeId, accountId, otpCode);
    if (verified.ok) {
      return { ok: true, method: 'otp' };
    }
    return { ok: false, error: verified.error, message: verified.message };
  }

  return { ok: false, error: 'proof_missing', message: '该账户需要所有权证明（当前 Token、已登录 Session 或邮箱验证码）以查看或签发 Token。' };
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function sendAccountLoginEmail(email, code, accountUsername) {
  const safeUsername = escapeHtml(accountUsername);
  const subject = '[Leandata] 账户登录验证码';
  const text = `您好 ${accountUsername}：\n\n您正在登录 Leandata 账户管理中心。\n\n您的验证码是：${code}\n\n该验证码 10 分钟内有效，最多可尝试 5 次。若非本人操作，请忽略此邮件。`;
  const html = `<div style="font-family:sans-serif;max-width:540px;margin:auto;padding:24px;border:1px solid #e0e0e0;border-radius:8px;">
    <h2 style="margin:0 0 16px;color:#111;">账户登录验证码</h2>
    <p style="color:#444;font-size:14px;line-height:1.6;">您好 <strong>${safeUsername}</strong>：</p>
    <p style="color:#444;font-size:14px;line-height:1.6;">您正在登录 Leandata 账户管理中心。请在登录界面输入以下验证码：</p>
    <div style="margin:24px 0;padding:16px;background:#f5f7fa;border-radius:6px;font-size:28px;font-weight:bold;letter-spacing:4px;font-family:monospace;text-align:center;color:#0f52ba;">${code}</div>
    <p style="color:#666;font-size:13px;line-height:1.5;">验证码在 10 分钟内有效，最多允许尝试 5 次。为了账户安全，切勿将验证码泄露给他人。<br>若非本人操作，请忽略此邮件。</p>
  </div>`;

  if (emailSetting('EMAIL_TEST_MODE') === 'memory' || process.env.NODE_ENV === 'test') {
    testAccountLoginEmails.push({
      email,
      code,
      subject,
      text,
      html,
      sent_at: new Date().toISOString()
    });
    return { messageId: `test-login-${testAccountLoginEmails.length}` };
  }

  const config = emailSmtpConfig();
  if (!config) throw new Error('SMTP email configuration is incomplete');
  return sendSmtpMail({ config, to: email, subject, text, html });
}

function getLastTestAccountLoginEmail() {
  return testAccountLoginEmails[testAccountLoginEmails.length - 1] || null;
}

function clearTestAccountLoginEmails() {
  testAccountLoginEmails.length = 0;
}

function verificationRequestKey(req, email) {
  const address = getClientIp(req);
  return `${email}:${address}`;
}

function checkVerificationSendRate(req, email) {
  const key = verificationRequestKey(req, email);
  const now = Date.now();
  const recent = (verificationSendAttempts.get(key) || [])
    .filter(timestamp => now - timestamp < EMAIL_CODE_SEND_WINDOW_MS);
  verificationSendAttempts.set(key, recent);
  if (recent.length >= EMAIL_CODE_SEND_MAX) {
    return {
      allowed: false,
      retryAfter: Math.max(1, Math.ceil((recent[0] + EMAIL_CODE_SEND_WINDOW_MS - now) / 1000))
    };
  }
  recent.push(now);
  verificationSendAttempts.set(key, recent);
  return { allowed: true, retryAfter: 0 };
}

function readEmailTemplate() {
  const stored = readJSON(EMAIL_TEMPLATE_FILE, {});
  return {
    subject: String(stored.subject || DEFAULT_EMAIL_TEMPLATE.subject),
    text: String(stored.text || DEFAULT_EMAIL_TEMPLATE.text),
    html: String(stored.html || DEFAULT_EMAIL_TEMPLATE.html),
    updated_at: stored.updated_at || null
  };
}

function renderEmailTemplate(templateValue, variables) {
  return String(templateValue).replace(/\{\{([a-z_]+)\}\}/gi, (full, key) => (
    Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key]) : full
  ));
}

function validateEmailTemplate(input) {
  const template = {
    subject: String(input?.subject || '').trim(),
    text: String(input?.text || ''),
    html: String(input?.html || '')
  };
  if (!template.subject || template.subject.length > 200) {
    return { error: '邮件主题不能为空且不能超过 200 个字符。' };
  }
  if (!template.text.trim() || template.text.length > 20_000) {
    return { error: '纯文本模板不能为空且不能超过 20000 个字符。' };
  }
  if (!template.html.trim() || template.html.length > 50_000) {
    return { error: 'HTML 模板不能为空且不能超过 50000 个字符。' };
  }

  const placeholders = new Set();
  for (const content of [template.subject, template.text, template.html]) {
    for (const match of content.matchAll(/\{\{([a-z_]+)\}\}/gi)) placeholders.add(match[1]);
  }
  const unknown = [...placeholders].filter(name => !EMAIL_TEMPLATE_PLACEHOLDERS.includes(name));
  if (unknown.length) {
    return { error: `存在不支持的占位符：${unknown.map(name => `{{${name}}}`).join(', ')}` };
  }
  if (!template.text.includes('{{code}}') || !template.html.includes('{{code}}')) {
    return { error: '纯文本和 HTML 模板都必须包含 {{code}}。' };
  }
  return { template };
}

function emailTemplatePreview(template) {
  const variables = {
    code: '123456',
    email: 'demo@example.com',
    expires_minutes: Math.floor(EMAIL_CODE_TTL_MS / 60_000),
    site_name: 'leandata proxy'
  };
  return {
    subject: renderEmailTemplate(template.subject, variables),
    text: renderEmailTemplate(template.text, variables),
    html: renderEmailTemplate(template.html, variables)
  };
}

function emailSmtpConfig() {
  const settings = currentEmailConfig();
  const host = String(settings.SMTP_HOST || '').trim();
  const user = String(settings.SMTP_USER || '').trim();
  const password = String(settings.SMTP_PASSWORD || '').trim();
  const port = Number(settings.SMTP_PORT || 587);
  const from = String(settings.MAIL_FROM || user).trim();
  if (!host || !user || !password || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!ANNOUNCE_EMAIL_RE.test(from)) return null;
  return {
    host,
    port,
    user,
    password,
    from,
    fromName: String(settings.MAIL_FROM_NAME || 'leandata.uk').trim()
  };
}

async function sendVerificationEmail(email, code) {
  const template = readEmailTemplate();
  const variables = {
    code,
    email,
    expires_minutes: Math.floor(EMAIL_CODE_TTL_MS / 60_000),
    site_name: 'leandata proxy'
  };
  const text = renderEmailTemplate(template.text, variables);
  const html = renderEmailTemplate(template.html, variables);
  const subject = renderEmailTemplate(template.subject, variables);
  if (emailSetting('EMAIL_TEST_MODE') === 'memory') {
    testVerificationEmails.push({ email, code, subject, text, html, sent_at: new Date().toISOString() });
    return { messageId: `test-${testVerificationEmails.length}` };
  }
  const config = emailSmtpConfig();
  if (!config) throw new Error('SMTP email configuration is incomplete');
  return sendSmtpMail({ config, to: email, subject, text, html });
}

function getLastTestVerificationEmail() {
  return testVerificationEmails[testVerificationEmails.length - 1] || null;
}

function clearTestVerificationEmails() {
  testVerificationEmails.length = 0;
}

function isSingleFileBindMountReplaceError(error) {
  return ['EBUSY', 'EXDEV'].includes(String(error?.code || ''));
}

function publishProxyUsersFile(data) {
  // Consumers mount the dedicated registry directory so atomic replacement is
  // visible. Set the reader group before publication, never after rename.
  const configuredGroup = process.env.PROXY_USERS_FILE_GID;
  let metadata = null;
  if (configuredGroup !== undefined && configuredGroup !== '') {
    if (!/^\d+$/.test(configuredGroup) || !Number.isSafeInteger(Number(configuredGroup))) {
      throw new Error('PROXY_USERS_FILE_GID must be a non-negative integer');
    }
    metadata = { gid: Number(configuredGroup), mode: 0o640 };
  } else if (fs.existsSync(PROXY_USERS_FILE)) {
    const stat = fs.statSync(PROXY_USERS_FILE);
    metadata = { gid: stat.gid, mode: stat.mode & 0o640 };
  }
  try {
    writeJSONAtomic(PROXY_USERS_FILE, data, metadata);
    return;
  } catch (error) {
    if (!isSingleFileBindMountReplaceError(error)) throw error;

    // Production exposes this registry to the UI as a writable single-file bind
    // mount. Linux rejects renaming over that mount point, so retain the normal
    // atomic path everywhere else and use a fsync'd in-place write only here.
    const serialized = JSON.stringify(data, null, 2);
    const descriptor = fs.openSync(PROXY_USERS_FILE, 'r+');
    try {
      if (metadata?.gid !== undefined) fs.fchownSync(descriptor, -1, metadata.gid);
      if (metadata?.mode !== undefined) fs.fchmodSync(descriptor, metadata.mode);
      fs.ftruncateSync(descriptor, 0);
      fs.writeFileSync(descriptor, serialized, 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
  }
}

const PRODUCT_UPDATES = [
  {
    id: 'history-backfill-cn-roadmap-visual-2026-09',
    date: '2026-09-20',
    title: '历史数据补齐，网站视觉升级；中国数据即将接入',
    title_en: 'Historical backfill complete and site refresh; China data coming soon',
    body: '主要改动：Morningstar 基本面、Spectral 订单流信号、十二个现金指数（SPX / NDX / VIX / DJI / VIX3M / VIX6M / RUT / DXY / TNX / VVIX / SKEW / VXN）分钟线已完成历史回填。以上数据均为每日更新。中国 A 股数据正在接入中，上线后将在此公布。另：GPU 租赁指数看板已上线，网站视觉同步升级。',
    body_en: 'Highlights: Morningstar fundamentals, Spectral tick-flow signals, and 1-minute bars for twelve cash indices (SPX / NDX / VIX / DJI / VIX3M / VIX6M / RUT / DXY / TNX / VVIX / SKEW / VXN) are fully backfilled. All of the above update daily. China A-share data is being onboarded and will be announced here. Also: the GPU rental index dashboard is live and the site visuals have been refreshed.',
    tag: 'Data coverage · Roadmap'
  },
  {
    id: 'financial-history-free-plan-2026-08',
    date: '2026-08-23',
    title: '财务历史与 Free 计划说明已更新',
    title_en: 'Financial history and Free plan guidance updated',
    body: '我们重新整理了文档，让常用接口和套餐范围更容易理解。Free 计划可查询最近 31 天的历史行情和最近两个期权到期周期；主动指定 FMP 或使用财务数据接口仍需 Premium。我们也修复了部分财报和基本面只能看到近一年数据的问题。股票日线默认使用持续更新的 Alpaca 数据，查不到时会自动尝试 FMP 历史归档，调用方式不变。',
    body_en: 'We reorganized the docs to make common endpoints and plan limits easier to understand. Free includes the most recent 31 days of market history and the nearest two option expiration cycles; explicitly requesting FMP or financial-data endpoints still requires Premium. We also fixed an issue that limited some statements and fundamentals to about one year. Daily stock history uses regularly updated Alpaca data first and automatically tries the FMP historical archive when no data is available, with no client changes required.',
    tag: 'Docs · Data coverage'
  },
  {
    id: 'auth-abuse-protection-2026-08',
    date: '2026-08-18',
    title: '认证滥用防护已启用：5 分钟临时封禁与 7/30 天隐私保留',
    title_en: 'Invalid-token abuse protection is live: five-minute bans and 7/30-day privacy retention',
    body: 'REST 与 WebSocket 现在都会对重复无效 Token 采用 5 次/60 秒软限流和 15 次/5 分钟触发、持续 5 分钟的临时封禁；封禁 5 分钟后自动解除，不会升级。伪匿名状态最多保留 7 天，去标识日聚合最多保留 30 天；原始 IP 与 Token 不记录、不持久化。',
    body_en: 'REST and WebSocket authentication now apply a 5-per-60s soft throttle and a 15-per-5m trigger for a five-minute temporary ban; each ban expires automatically after five minutes and bans do not escalate. Pseudonymous state is retained for at most 7 days and identifier-free daily aggregates for at most 30 days; raw IPs and tokens are never logged or persisted.',
    tag: 'Security · Auth'
  },
  {
    id: 'ws-symbol-error-isolation-2026-08',
    date: '2026-08-06',
    title: 'WebSocket 股票订阅现可逐 symbol 返回结果',
    title_en: 'WebSocket stock subscriptions now report per-symbol results',
    body: '股票 trades/quotes 会逐项向 Alpaca 确认。合法 symbol 保持订阅；错误 symbol 会单独返回 Alpaca 原始 code/msg，并附带 mode、channel、symbol 与 source。一个错误 symbol 不会再清空整批合法订阅。',
    body_en: 'Stock trades/quotes are now confirmed with Alpaca one item at a time. Valid symbols remain subscribed, while each rejected symbol returns Alpaca’s original code/msg plus mode, channel, symbol, and source. One bad symbol no longer clears the valid subscriptions in the same request.',
    tag: 'WebSocket · Stocks'
  },
  {
    id: 'fmp-premium-eod-2026-08',
    date: '2026-08-04',
    title: 'Premium 用户可试用 FMP fundamentals Beta',
    title_en: 'FMP fundamentals Beta for Premium',
    body: '我们采购的 bulk snapshot 已向 Premium 开放 statements、ratios、key metrics、TTM、growth、enterprise values 与 financial scores。数据可能被上游事后修订，并非严格 PIT；欢迎反馈 ticker、字段、period 或修订问题。',
    body_en: 'Premium now includes sample-universe statements, ratios, key metrics, TTM, growth, enterprise values, and financial scores from our purchased bulk snapshot. This is not strict PIT and upstream values may be revised; feedback is welcome.',
    tag: 'FMP · Premium'
  },
  {
    id: 'index-options-support-2026-07',
    date: '2026-07-29',
    title: 'Index options 支持已上线',
    title_en: 'Index options support is live',
    body: '现已支持 SPX / SPXW、VIX / VIXW、DJX 与 XSP 的实时订阅和已发布 REST 数据能力；具体请求方式见 Index Data 文档。',
    body_en: 'Realtime subscriptions and documented REST data access are available for SPX/SPXW, VIX/VIXW, DJX, and XSP. See Index Data in the docs.',
    tag: 'Options · Index'
  }
];

function publicProductFeedback(entry) {
  return {
    id: entry.id,
    message: entry.message,
    created_at: entry.created_at,
    status: entry.status || 'received'
  };
}

function productFeedbackAllowed(userId) {
  const key = String(userId || '');
  const now = Date.now();
  const recent = (productFeedbackAttempts.get(key) || [])
    .filter(timestamp => now - timestamp < 60 * 60 * 1000);
  productFeedbackAttempts.set(key, recent);
  return recent.length < 5;
}

function paymentTokenHash(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function paymentTokenMatches(token, expectedHash) {
  return Boolean(token && expectedHash && safeEqual(paymentTokenHash(token), expectedHash));
}

async function refreshRegistrationCheckout(pending, entry) {
  const checkoutToken = crypto.randomBytes(32).toString('base64url');
  entry.checkout_token_hash = paymentTokenHash(checkoutToken);
  entry.checkout_token_issued_at = new Date().toISOString();
  (await writePortalJSON(PENDING_FILE, pending));
  return {
    checkout_token: checkoutToken,
    checkout_url: `/checkout?checkout_token=${encodeURIComponent(checkoutToken)}`
  };
}

function loadPrivatePaymentEnvFile(filepath) {
  try {
    const stat = fs.statSync(filepath);
    if ((stat.mode & 0o077) !== 0) return {};
    const values = {};
    for (const rawLine of fs.readFileSync(filepath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const splitAt = line.indexOf('=');
      const key = line.slice(0, splitAt).trim();
      let value = line.slice(splitAt + 1).trim();
      if (
        value.length >= 2
        && ((value.startsWith('"') && value.endsWith('"'))
          || (value.startsWith("'") && value.endsWith("'")))
      ) value = value.slice(1, -1);
      values[key] = value;
    }
    return values;
  } catch {
    return {};
  }
}

function stripePaymentSetting(name) {
  return String(process.env[name] || loadPrivatePaymentEnvFile(STRIPE_PAYMENT_ENV_FILE)[name] || '').trim();
}

function zpayPaymentSetting(name) {
  return String(process.env[name] || loadPrivatePaymentEnvFile(ZPAY_PAYMENT_ENV_FILE)[name] || '').trim();
}

function stripeSecretKey() {
  return stripePaymentSetting('STRIPE_SECRET_KEY');
}

function zpayMerchantId() {
  return zpayPaymentSetting('ZPAY_PID');
}

function zpayMerchantKey() {
  return zpayPaymentSetting('ZPAY_KEY');
}

function stripeConfigured() {
  return Boolean(
    stripeSecretKey()
    && stripePaymentSetting('STRIPE_WEBHOOK_SECRET')
  );
}

function zpayConfigured() {
  return Boolean(zpayMerchantId() && zpayMerchantKey());
}

async function createStripeCheckoutSession(order, bundle, customerEmail, successUrl, cancelUrl) {
  const providerCharge = order.provider_charge;
  if (!providerCharge
      || !Number.isSafeInteger(providerCharge.amount_minor)
      || providerCharge.amount_minor < 1
      || !['CAD', 'USD'].includes(providerCharge.currency)) {
    throw new Error('Stripe charge currency is invalid.');
  }
  const form = new URLSearchParams();
  const checkoutLocale = order.checkout_locale === 'en' ? 'en' : 'zh';
  form.set('mode', 'payment');
  form.set('locale', checkoutLocale);
  form.set('client_reference_id', order.id);
  if (customerEmail) form.set('customer_email', customerEmail);
  form.set('line_items[0][price_data][currency]', providerCharge.currency.toLowerCase());
  form.set('line_items[0][price_data][unit_amount]', String(providerCharge.amount_minor));
  form.set(
    'line_items[0][price_data][product_data][name]',
    checkoutLocale === 'en' ? `Leandata ${bundle.name} Plan` : `Leandata ${bundle.name} 套餐`
  );
  form.set(
    'line_items[0][price_data][product_data][description]',
    checkoutLocale === 'en'
      ? `${bundle.months} ${bundle.months === 1 ? 'month' : 'months'} of data access`
      : `${bundle.months} 个月数据访问`
  );
  form.set('line_items[0][quantity]', '1');
  form.set('metadata[order_id]', order.id);
  form.set('metadata[bundle_id]', bundle.id);
  form.set('metadata[order_kind]', order.kind);
  form.set('payment_intent_data[metadata][order_id]', order.id);
  form.set('payment_intent_data[metadata][bundle_id]', bundle.id);
  form.set('success_url', successUrl);
  form.set('cancel_url', cancelUrl);

  const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${stripeSecretKey()}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': `checkout-session-${order.id}`,
      'Stripe-Version': '2026-02-25.clover',
      'User-Agent': 'Leandata-Checkout/1.0'
    },
    body: form.toString()
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error?.message || `Stripe API returned HTTP ${response.status}.`);
  }
  if (!payload.id || !payload.url) {
    throw new Error('Stripe Checkout response did not include a session ID and URL.');
  }
  return payload;
}

function constructStripeWebhookEvent(payload, signatureHeader, webhookSecret) {
  const signatureParts = String(signatureHeader || '').split(',');
  let timestamp = '';
  const signatures = [];
  for (const part of signatureParts) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === 't') timestamp = value;
    if (key === 'v1') signatures.push(value);
  }
  if (!/^\d+$/.test(timestamp) || signatures.length === 0) {
    throw new Error('Stripe-Signature header is malformed.');
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) {
    throw new Error('Stripe webhook timestamp is outside the allowed tolerance.');
  }
  const rawPayload = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${timestamp}.`, 'utf8')
    .update(rawPayload)
    .digest('hex');
  if (!signatures.some(signature => safeEqual(signature, expected))) {
    throw new Error('Stripe webhook signature does not match.');
  }
  return JSON.parse(rawPayload.toString('utf8'));
}

function paymentBaseUrl(req) {
  const configured = String(
    process.env.PAYMENT_PUBLIC_BASE_URL
    || zpayPaymentSetting('PAYMENT_PUBLIC_BASE_URL')
    || stripePaymentSetting('PAYMENT_PUBLIC_BASE_URL')
    || ''
  ).trim();
  if (configured) return configured.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`.replace(/\/+$/, '');
}

function enabledPaymentMethods() {
  const mockEnabled = process.env.PAYMENT_MOCK_ENABLED === 'true';
  const methods = [{
    id: 'alipay',
    name: '支付宝',
    color: '#1677ff',
    configured: zpayConfigured(),
    available: mockEnabled || zpayConfigured(),
    status: mockEnabled || zpayConfigured()
      ? null
      : '暂不可用'
  }];
  if (process.env.PAYMENT_WECHAT_ENABLED === 'true') {
    methods.push({
      id: 'wechat_pay',
      name: '微信支付',
      color: '#07c160',
      available: true,
      status: null
    });
  }
  methods.push({
    id: 'stripe_card',
    name: '信用卡 / 借记卡',
    color: '#635bff',
    configured: stripeConfigured(),
    available: stripeConfigured() || mockEnabled,
    status: stripeConfigured() || mockEnabled ? null : '暂不可用',
    currencies: ['CAD', 'USD'].map(currency => ({ currency }))
  });
  return methods;
}

async function stripeProviderCharge(bundle, requestedCurrency) {
  const currency = String(requestedCurrency || 'CAD').trim().toUpperCase();
  const usdMonthlyMinor = STRIPE_MONTHLY_PRICES_USD_MINOR[bundle?.tier];
  if (!Number.isSafeInteger(usdMonthlyMinor)) return null;
  if (currency === 'USD') {
    return {
      currency,
      amount_minor: usdMonthlyMinor * bundle.months,
      monthly_amount_minor: usdMonthlyMinor
    };
  }
  if (currency === 'CAD') {
    // CAD is anchored to USD: converted at the current USD->CAD rate so the
    // Stripe charge tracks FX instead of a stale static table.
    const fx = await getUsdToCadRate();
    const cadMonthlyMinor = cadMonthlyFromUsd(usdMonthlyMinor, fx.rate);
    return {
      currency,
      amount_minor: cadMonthlyMinor * bundle.months,
      monthly_amount_minor: cadMonthlyMinor,
      fx_usd_cad: fx.rate,
      fx_source: fx.source
    };
  }
  return null;
}

function zpayProviderCharge(bundle) {
  return {
    currency: 'CNY',
    amount_minor: bundle.amount_cny_fen,
    monthly_amount_minor: bundle.monthly_amount_cny_fen
  };
}

function zpayMoney(amountMinor) {
  return (Number(amountMinor) / 100).toFixed(2);
}

function zpaySignature(parameters, merchantKey) {
  const canonical = Object.entries(parameters)
    .filter(([key, value]) => key !== 'sign' && key !== 'sign_type' && value !== undefined && value !== null && String(value) !== '')
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('&');
  return crypto.createHash('md5').update(`${canonical}${merchantKey}`, 'utf8').digest('hex');
}

function zpayReturnUrl(req, order, checkoutToken) {
  const params = new URLSearchParams({
    zpay_order: order.id,
    ...(order.kind === 'registration' && checkoutToken
      ? { checkout_token: checkoutToken }
      : {})
  });
  return `${paymentBaseUrl(req)}/checkout?${params.toString()}`;
}

function createZpayCheckoutUrl(req, order, bundle, checkoutToken) {
  const params = {
    pid: zpayMerchantId(),
    type: 'alipay',
    out_trade_no: order.id,
    notify_url: `${paymentBaseUrl(req)}/api/payment/zpay/notify`,
    return_url: zpayReturnUrl(req, order, checkoutToken),
    name: `Leandata ${bundle.name} ${bundle.months}M`,
    money: zpayMoney(order.provider_charge.amount_minor),
    sign_type: 'MD5'
  };
  params.sign = zpaySignature(params, zpayMerchantKey());
  return `https://z-pay.cn/submit.php?${new URLSearchParams(params).toString()}`;
}

async function readPaymentOrders() { return commerceStore.list(); }

function publicPaymentBundle(bundle, fxSnapshot) {
  const fx = fxSnapshot || peekUsdToCadRate();
  return {
    id: bundle.id,
    tier: bundle.tier,
    mode: bundle.mode || null,
    months: bundle.months,
    days: bundle.days,
    currency: bundle.currency,
    amount_cny_fen: bundle.amount_cny_fen,
    monthly_amount_cny_fen: bundle.monthly_amount_cny_fen,
    // USD anchor (source of truth) plus the CAD amount resolved at the
    // snapshot rate. Kept as `stripe_monthly_prices_minor` for backward
    // compatibility with deployed checkout clients.
    stripe_monthly_prices_usd_minor: { ...STRIPE_MONTHLY_PRICES_USD_MINOR },
    stripe_monthly_prices_minor: stripeMonthlyPricesForRate(bundle.tier, fx.rate),
    fx_usd_cad: { rate: fx.rate, as_of: fx.asOf || fx.as_of, source: fx.source },
    name: bundle.name,
    summary: bundle.summary,
    features: bundle.features,
    renewal_only: bundle.renewal_only,
    catalog_version: bundle.catalog_version || null,
    catalog_sha256: bundle.catalog_sha256 || null,
    capabilities: bundle.permissions || null
  };
}

function publicPaymentOrder(order) {
  const needsAttention = order.status === 'FAILED' || order.status === 'MANUAL_REVIEW';
  return {
    id: order.id,
    kind: order.kind,
    status: order.status,
    bundle: publicPaymentBundle(order.bundle),
    payment_method: order.payment_method,
    provider: order.provider,
    provider_charge: order.provider_charge || null,
    created_at: order.created_at,
    paid_at: order.paid_at || null,
    completed_at: order.completed_at || null,
    retryable: order.status === 'FAILED' && order.payment_status === 'PAID',
    error: needsAttention ? (order.last_error || '支付订单需要人工检查。') : null,
    account: order.account || null
  };
}

function cleanAdminSessions() {
  const now = Date.now();
  for (const [token, session] of adminSessions.entries()) {
    if (now - session.created_at >= ADMIN_ABSOLUTE_TIMEOUT_MS || now - session.last_active_at >= ADMIN_IDLE_TIMEOUT_MS) {
      adminSessions.delete(token);
    }
  }
}

function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'];
  if (!token || typeof token !== 'string') {
    return res.status(401).json({ success: false, message: 'Admin auth required.' });
  }
  const session = adminSessions.get(token);
  if (!session) {
    return res.status(401).json({ success: false, message: 'Admin auth required.' });
  }
  const now = Date.now();
  if (now - session.created_at >= ADMIN_ABSOLUTE_TIMEOUT_MS) {
    adminSessions.delete(token);
    return res.status(401).json({ success: false, message: 'Admin session expired (absolute timeout).' });
  }
  if (now - session.last_active_at >= ADMIN_IDLE_TIMEOUT_MS) {
    adminSessions.delete(token);
    return res.status(401).json({ success: false, message: 'Admin session expired (idle timeout).' });
  }
  session.last_active_at = now;
  next();
}

function checkAdminLoginAllowed(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  adminLoginGlobalAttempts = adminLoginGlobalAttempts.filter(ts => now - ts < ADMIN_LOGIN_WINDOW_MS);
  if (adminLoginGlobalAttempts.length >= ADMIN_LOGIN_GLOBAL_MAX) {
    const retryAfter = Math.max(1, Math.ceil((adminLoginGlobalAttempts[0] + ADMIN_LOGIN_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfter };
  }
  const ipAttempts = getBoundedAttempts(adminLoginIpAttempts, ip, ADMIN_LOGIN_WINDOW_MS, 1000);
  if (ipAttempts.length >= ADMIN_LOGIN_IP_MAX) {
    const retryAfter = Math.max(1, Math.ceil((ipAttempts[0] + ADMIN_LOGIN_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfter };
  }
  return { allowed: true, retryAfter: 0 };
}

function recordAdminLoginFailure(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  adminLoginGlobalAttempts.push(now);
  recordBoundedAttempt(adminLoginIpAttempts, ip, ADMIN_LOGIN_WINDOW_MS, 1000);
}

function clearAdminLoginFailures(req) {
  const ip = getClientIp(req);
  adminLoginIpAttempts.delete(ip);
}

function parseCookies(req) {
  const cookies = {};
  const cookieHeader = req?.headers?.cookie;
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      // Malformed cookie ignored without stack leakage
    }
  }
  return cookies;
}

function sessionTtlMs(sessionId) {
  return String(sessionId).startsWith('r.') ? ACCOUNT_REMEMBER_TTL_MS : ACCOUNT_SESSION_TTL_MS;
}

function setAccountSessionCookie(res, sessionId) {
  const maxAgeSeconds = Math.floor(sessionTtlMs(sessionId) / 1000);
  res.setHeader(
    'Set-Cookie',
    `${ACCOUNT_SESSION_COOKIE}=${encodeURIComponent(sessionId)}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Strict`
  );
}

function clearAccountSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${ACCOUNT_SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`
  );
}

function safeEqual(left, right) {
  const a = crypto.createHash('sha256').update(String(left || ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(right || ''), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function accountLoginAllowed(req, accountId = null) {
  const ip = getClientIp(req);
  const ipAttempts = getBoundedAttempts(accountLoginAttempts, `ip:${ip}`, ACCOUNT_LOGIN_WINDOW_MS, 3000);
  if (ipAttempts.length >= ACCOUNT_LOGIN_IP_MAX_ATTEMPTS) {
    return false;
  }

  if (accountId) {
    const accountAttempts = getBoundedAttempts(accountLoginAttempts, `acc:${accountId}`, ACCOUNT_LOGIN_WINDOW_MS, 3000);
    if (accountAttempts.length >= ACCOUNT_LOGIN_ACCOUNT_MAX_ATTEMPTS) {
      return false;
    }
  }
  return true;
}

function recordAccountLoginFailure(req, accountId = null) {
  const ip = getClientIp(req);
  recordBoundedAttempt(accountLoginAttempts, `ip:${ip}`, ACCOUNT_LOGIN_WINDOW_MS, 3000);
  if (accountId) {
    recordBoundedAttempt(accountLoginAttempts, `acc:${accountId}`, ACCOUNT_LOGIN_WINDOW_MS, 3000);
  }
}

function clearAccountLoginFailures(req, accountId = null) {
  const ip = getClientIp(req);
  accountLoginAttempts.delete(`ip:${ip}`);
  if (accountId) {
    accountLoginAttempts.delete(`acc:${accountId}`);
  }
}

function checkAccountLoginCodeIpRate(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const ipAttempts = getBoundedAttempts(accountLoginCodeSendAttempts, `ip:${ip}`, ACCOUNT_LOGIN_CODE_WINDOW_MS, 3000);
  if (ipAttempts.length >= ACCOUNT_LOGIN_CODE_IP_MAX) {
    const retryAfter = Math.max(1, Math.ceil((ipAttempts[0] + ACCOUNT_LOGIN_CODE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfter };
  }
  return { allowed: true, retryAfter: 0 };
}

function checkAccountLoginCodeAccountRate(req, accountId) {
  const now = Date.now();
  const accountAttempts = getBoundedAttempts(accountLoginCodeSendAttempts, `acc:${accountId}`, ACCOUNT_LOGIN_CODE_WINDOW_MS, 3000);

  if (accountAttempts.length > 0) {
    const lastSent = accountAttempts[accountAttempts.length - 1];
    if (now - lastSent < ACCOUNT_LOGIN_CODE_COOLDOWN_MS) {
      const retryAfter = Math.max(1, Math.ceil((lastSent + ACCOUNT_LOGIN_CODE_COOLDOWN_MS - now) / 1000));
      return { allowed: false, retryAfter };
    }
  }

  if (accountAttempts.length >= ACCOUNT_LOGIN_CODE_ACCOUNT_MAX) {
    const retryAfter = Math.max(1, Math.ceil((accountAttempts[0] + ACCOUNT_LOGIN_CODE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfter };
  }

  return { allowed: true, retryAfter: 0 };
}

function recordAccountLoginCodeIpSent(req) {
  const ip = getClientIp(req);
  recordBoundedAttempt(accountLoginCodeSendAttempts, `ip:${ip}`, ACCOUNT_LOGIN_CODE_WINDOW_MS, 3000);
}

function recordAccountLoginCodeAccountSent(req, accountId) {
  recordBoundedAttempt(accountLoginCodeSendAttempts, `acc:${accountId}`, ACCOUNT_LOGIN_CODE_WINDOW_MS, 3000);
}

async function findLocalAccount(userId) {
  return (await readPortalJSON(USERS_FILE)).find(user => accountRegistryId(user) === userId) || null;
}

async function findProxyAccount(userId) {
  const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
  return (proxyData.users || []).find(user => user.user_id === userId) || null;
}

const ACCOUNT_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function canonicalAccountIdentity({ username, phone, email }) {
  return {
    username: String(username || '').trim().toLocaleLowerCase('en-US'),
    phone: String(phone || '').trim(),
    email: String(email || '').trim().toLocaleLowerCase('en-US')
  };
}

function hasCompleteAccountIdentity(identity) {
  return Boolean(identity.username && identity.phone);
}

function sameAccountIdentity(record, identity) {
  const candidate = canonicalAccountIdentity(record || {});
  return hasCompleteAccountIdentity(candidate)
    && candidate.username === identity.username
    && candidate.phone === identity.phone;
}

function accountRegistryId(record) {
  return String(record?.account_id || record?.username || '').trim();
}

function accountRegistryIdForNewIdentity(identity, displayUsername, users, proxyUsers) {
  const usernameAlreadyUsed = [
    ...(Array.isArray(users) ? users : []),
    ...(Array.isArray(proxyUsers) ? proxyUsers : [])
  ].some(record => canonicalAccountIdentity(record).username === identity.username);
  if (!usernameAlreadyUsed) return String(displayUsername || '').trim();

  const suffix = crypto
    .createHash('sha256')
    .update(`${identity.username}\u0000${identity.phone}\u0000${identity.email}`, 'utf8')
    .digest('hex')
    .slice(0, 20);
  return `account-${suffix}`;
}

async function findLocalAccountByIdentity(identity) {
  return (await readPortalJSON(USERS_FILE)).filter(user => sameAccountIdentity(user, identity));
}

// Login email identifies the existing account; registration identity is unchanged.
async function findAccountLoginMatches(credential) {
  const phone = String(credential.phone || '').trim();
  const email = normalizeEmail(credential.email || '');
  const username = String(credential.user_id || credential.username || '').trim();
  const users = await readPortalJSON(USERS_FILE);
  const registry = await readPortalJSON(PROXY_USERS_FILE, { users: [] });
  // Repeated rows for one unchanged identity are one login candidate. Conflicting
  // identities stay blocked; this does not repair or rewrite stored records.
  const candidates = new Map();
  const conflicts = new Set();
  for (const user of users) {
    const id = accountRegistryId(user);
    const proxy = registry.users.find(row => row.user_id === id);
    const identity = { user, phone: String(user.phone || '').trim(),
      email: normalizeEmail(user.email || proxy?.email || '') };
    const prior = candidates.get(id);
    if (prior && (prior.phone !== identity.phone || prior.email !== identity.email)) conflicts.add(id);
    if (!prior) candidates.set(id, identity);
  }
  const unique = [...candidates.entries()].filter(([id]) => !conflicts.has(id)).map(([, value]) => value);
  if (email) {
    // Only a verified email already on the account identifies it; an account without one
    // can never be matched by a caller-supplied address (binding needs a token session).
    return unique.filter(row => (!username || accountRegistryId(row.user) === username || row.user.username === username)
      && (!phone || row.phone === phone) && row.email && row.email === email).map(row => row.user);
  }
  if (!credential.user_id && !credential.username) {
    return unique.filter(row => phone && row.phone === phone).map(row => row.user);
  }
  return findLocalAccountByIdentity(canonicalAccountIdentity({
    username: credential.user_id || credential.username, phone
  }));
}

function maskToken(token) {
  const value = String(token || '');
  if (value.length < 12) return value ? '••••••••' : null;
  return `${value.slice(0, 6)}····${value.slice(-4)}`;
}

async function createAccountSession(userId, remember = false) {
  const sessionId = (remember ? 'r.' : 's.') + crypto.randomBytes(32).toString('base64url');
  await portalStore.createSession(userId, sessionId, sessionTtlMs(sessionId));
  return sessionId;
}

async function resolveAccountSession(req) {
  const sessionId = parseCookies(req)[ACCOUNT_SESSION_COOKIE];
  if (!sessionId) return null;
  return portalStore.resolveSession(sessionId, sessionTtlMs(sessionId));
}

async function requireAccount(req, res, next) {
  await portalStore.flush();
  const resolved = (await resolveAccountSession(req));
  if (!resolved) {
    clearAccountSessionCookie(res);
    return res.status(401).json({ success: false, message: '请先登录账户管理中心。' });
  }
  const localUser = (await findLocalAccount(resolved.session.user_id));
  const proxyUser = (await findProxyAccount(resolved.session.user_id));
  if (!localUser || !proxyUser || !proxyUser.token) {
    await portalStore.deleteSession(resolved.sessionId);
    clearAccountSessionCookie(res);
    return res.status(401).json({ success: false, message: '账户凭证已失效，请联系管理员。' });
  }
  const entitlement=subscriptionPolicy.project(proxyUser,localUser,await readPaymentOrders());
  req.account = {
    sessionId: resolved.sessionId,
    userId: resolved.session.user_id,
    localUser:entitlement.account,
    proxyUser:entitlement.principal
  };
  next();
}

async function latestRenewalFor(userId) {
  return (await readPortalJSON(PENDING_FILE))
    .filter(item => item.type === 'renewal' && accountRegistryId(item) === userId)
    .sort((left, right) => String(right.requested_at || '').localeCompare(String(left.requested_at || '')))[0] || null;
}

function publicRenewalStatus(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    status: entry.status,
    tier: entry.tier,
    mode: entry.mode || null,
    months: entry.months || Math.max(1, Math.round(Number(entry.renew_days || 30) / 30)),
    requested_at: entry.requested_at || entry.registered_at || null,
    approved_at: entry.approved_at || null,
    rejected_at: entry.rejected_at || null,
    reject_reason: entry.status === 'rejected' ? (entry.reject_reason || '审核未通过') : null
  };
}

async function fetchAccountUsage(url, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal
    });
    if (!response.ok) return null;
    return await response.json();
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * No-op since v2 mounts the same users.json into REST and WS services.
 * users.json is local to the Aliyun host; nothing is copied to a remote proxy.
 * Signature kept for backward compatibility.
 */
function syncToEC2() {
  return;
}

/**
 * No-op (see syncToEC2). Always resolves success; users.json is local to Aliyun.
 * Signature kept for backward compatibility.
 */
function syncToEC2Async() {
  return Promise.resolve({ ok: true, message: 'Local registry (no remote sync needed)' });
}

/**
 * Write proxy users file. (WS proxy reads the same local users.json.)
 */
async function writeProxyUsersAndSync(data) {
  (await writePortalJSON(PROXY_USERS_FILE, data));
  syncToEC2();
}

async function writeProxyUsersAndSyncAsync(data) {
  const beforeCount = data.users ? data.users.length : 0;
  (await writeProxyUsersFile(data));

  // Post-write verification: read back and confirm user count matches
  try {
    const readBack = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
    const afterCount = (readBack.users || []).length;
    if (afterCount !== beforeCount) {
      console.error(`[GUARD] Post-write mismatch! Wrote ${beforeCount} users, read back ${afterCount}. File: ${PROXY_USERS_FILE}`);
      return { ok: false, message: `Post-write mismatch: wrote ${beforeCount}, read ${afterCount}` };
    }
  } catch (err) {
    console.error(`[GUARD] Post-write read-back failed: ${err.message}`);
    return { ok: false, message: `Read-back failed: ${err.message}` };
  }

  const result = await syncToEC2Async();
  return result;
}

/**
 * Resolve permissions for a tier, taking mode into account for value tier.
 */


/**
 * Compute expiry date from tier config.
 */
function computeExpiry(tierConfig) {
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + (tierConfig.expiryDays || 30));
  return expiry.toISOString();
}

function publicPlan(tierId) {
  if (tierId === 'free') {
    return {
      id: 'free',
      name: 'Free',
      permanent: true,
      rest_history_window_days: PRODUCT_CATALOG.tiers.free.constraints.history_days,
      option_expirations: PRODUCT_CATALOG.tiers.free.constraints.option_expirations,
      ws_channels: ['stocks','options','overnight','crypto','news','boats'],
      catalog_version: PRODUCT_CATALOG.version,
      catalog_sha256: PRODUCT_CATALOG_SHA256
    };
  }
  return {
    id: tierId || 'unknown',
    name: PAYMENT_PLAN_DETAILS[tierId]?.name || tierId || 'Unknown'
  };
}

async function provisionFreeRegistration(entry) {
  const tierConfig = TIERS.free;
  const permissions = resolvePermissions(tierConfig);
  const users = (await readPortalJSON(USERS_FILE));
  const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
  if (!Array.isArray(proxyData.users)) proxyData.users = [];
  const accountId = entry.account_id || accountRegistryIdForNewIdentity(
    canonicalAccountIdentity(entry),
    entry.username,
    users,
    proxyData.users
  );
  if (users.some(user => accountRegistryId(user) === accountId)
      || proxyData.users.some(user => String(user.user_id || '').trim() === accountId)) {
    const error = new Error('该账户组合已有访问凭据；请使用账户管理。');
    error.statusCode = 409;
    throw error;
  }

  const token = crypto.randomUUID();
  // Free is a permanent tier, not a 30-day grant: the proxy entry carries no
  // expires_at (edge treats a missing expiry as never-expiring; an empty
  // string would mean inactive, so the field is omitted entirely).
  const localUser = {
    username: entry.username,
    phone: entry.phone,
    ...(entry.email && { email: entry.email }),
    ...(entry.email_verified && {
      email_verified: true,
      email_verified_at: entry.email_verified_at || null
    }),
    account_id: accountId,
    role: tierConfig.role,
    tier: 'free',
    permissions,
    registered_at: entry.registered_at,
    approved_at: new Date().toISOString()
  };
  const proxyUser = {
    token,
    user_id: accountId,
    ...(entry.email && { email: entry.email }),
    ...(entry.email_verified && { email_verified: true }),
    role: tierConfig.role,
    permissions
  };
  const projection=subscriptionPolicy.project(proxyUser,localUser);
  Object.assign(proxyUser,projection.principal);Object.assign(localUser,projection.account);
  const nextUsers = [...users, localUser];
  const nextProxyData = { ...proxyData, users: [...proxyData.users, proxyUser] };

  try {
    const syncResult = await writeProxyUsersAndSyncAsync(nextProxyData);
    if (!syncResult.ok) throw new Error('数据服务注册表同步失败。');
    (await writePortalJSON(USERS_FILE, nextUsers));
  } catch (cause) {
    console.error('[REGISTRATION] Free provisioning failed', {
      code: cause?.code || 'unknown',
      syscall: cause?.syscall || null,
      message: String(cause?.message || 'unknown').slice(0, 160)
    });
    try { (await writeProxyUsersFile(proxyData)); } catch (_) {}
    try { (await writePortalJSON(USERS_FILE, users)); } catch (_) {}
    const error = new Error('Free 计划开通失败，请稍后重试。');
    error.statusCode = 503;
    throw error;
  }
  return { token, expiresAt: null, role: tierConfig.role };
}

// Downgrade paid accounts past their expiry to the permanent free tier
// instead of cutting them off. Runs on startup and on a timer; the registry
// file is the edge's entitlement source, so this is what un-breaks edge
// enforcement. Local users.json roles are mirrored for admin display.
async function downgradeExpiredToFree() {
  return portalStore.mutate(downgradeExpiredToFreeUnlocked);
}

async function downgradeExpiredToFreeUnlocked() {
  const proxyData = await readPortalJSON(PROXY_USERS_FILE, {users:[]});
  const users = await readPortalJSON(USERS_FILE, []);
  const orders = await readPaymentOrders();
  const counts=new Map();for(const p of proxyData.users || []) counts.set(p.user_id,(counts.get(p.user_id)||0)+1);
  const activeIds = new Set();
  for (const p of proxyData.users || []) {
    if (p.subscriptions || !p.expires_at || Date.parse(p.expires_at)>Date.now()) activeIds.add(p.user_id);
  }
  let changed=0;
  for (let index=0;index<(proxyData.users || []).length;index++) {
    const p=proxyData.users[index];
    if (!p || !p.user_id || ['test','unrestricted'].includes(p.role)) continue;
    if(counts.get(p.user_id)>1){console.error('[SUBSCRIPTIONS] Skipped duplicate identity',p.user_id);continue;}
    if (!p.subscriptions && p.expires_at && Date.parse(p.expires_at)<=Date.now() && activeIds.has(p.user_id)) { console.error('[SUBSCRIPTIONS] Skipped expired duplicate identity');continue; }
    const localIndex=users.findIndex(user=>accountRegistryId(user)===p.user_id);
    const state=subscriptionPolicy.project(p,localIndex>=0?users[localIndex]:{},orders);
    if (!state.managed || !state.changed) continue;
    proxyData.users[index]=state.principal;if(localIndex>=0) users[localIndex]=state.account;changed++;
  }
  if (!changed) return {converted:0};
  const sync=await writeProxyUsersAndSyncAsync(proxyData);
  if (!sync.ok) throw new Error('Subscription projection publication failed');
  await writePortalJSON(USERS_FILE,users);
  return {converted:changed};
}

function computeRenewalExpiry(currentExpiry, days) {
  const now = new Date();
  const current = currentExpiry ? new Date(currentExpiry) : null;
  const base = current && !Number.isNaN(current.getTime()) && current > now ? current : now;
  const expiry = new Date(base);
  expiry.setDate(expiry.getDate() + (Number(days) || 30));
  return expiry.toISOString();
}

async function resolvePaymentCheckoutContext(req, checkoutToken) {
  const token = String(checkoutToken || '').trim();
  if (token) {
    const entry = (await readPortalJSON(PENDING_FILE)).find(item =>
      item.type === 'registration'
      && item.status === 'payment_pending'
      && paymentTokenMatches(token, item.checkout_token_hash)
    );
    if (!entry) return null;
    return {
      kind: 'registration',
      registration: entry,
      suggested_tier: entry.tier || 'standard',
      suggested_mode: entry.mode || null
    };
  }

  const resolved = (await resolveAccountSession(req));
  if (!resolved) return null;
  const localUser = (await findLocalAccount(resolved.session.user_id));
  const proxyUser = (await findProxyAccount(resolved.session.user_id));
  if (!localUser || !proxyUser || !proxyUser.token) return null;
  return {
    kind: 'renewal',
    user_id: resolved.session.user_id,
    localUser,
    proxyUser,
    suggested_tier: localUser.tier || proxyUser.role || 'standard',
    suggested_mode: localUser.mode || null
  };
}

function paymentBundleAllowedForContext(bundle, context) {
  if (!bundle || !context) return false;
  if (context.kind === 'registration') {
    return bundle.renewal_only !== true;
  }
  return ['basic', 'value', 'standard', 'premium', 'china'].includes(bundle.tier);
}

function checkoutPlansForContext(context) {
  const allowedTiers = context.kind === 'registration'
    ? ['value', 'standard', 'premium', 'china']
    : ['basic', 'value', 'standard', 'premium', 'china'];
  return allowedTiers.map(tier => {
    const details = PAYMENT_PLAN_DETAILS[tier];
    return {
      id: tier,
      name: details.name,
      summary: details.summary,
      features: details.features,
      modes: details.modes || [],
      monthly_amount_cny_fen: PAYMENT_MONTHLY_PRICES_CNY_FEN[tier],
      duration_months: PAYMENT_DURATION_MONTHS
    };
  });
}

async function paymentOrderAccessAllowed(req, order, resumeToken, checkoutToken) {
  if (paymentTokenMatches(resumeToken, order.resume_token_hash)) return true;
  if (order.kind === 'registration'
      && paymentTokenMatches(checkoutToken, order.checkout_token_hash)) {
    return true;
  }
  const checkoutContext = (await resolvePaymentCheckoutContext(req, checkoutToken));
  if (checkoutContext?.kind === 'registration'
      && order.kind === 'registration'
      && order.registration_id === checkoutContext.registration.id) {
    return true;
  }
  const resolved = (await resolveAccountSession(req));
  return Boolean(
    resolved
    && order.kind === 'renewal'
    && order.user_id === resolved.session.user_id
  );
}

async function updatePaymentOrder(orderId, updater) { return commerceStore.update(orderId, updater); }

function fulfilledPaymentOrderIds(user) {
  return Array.isArray(user?.fulfilled_payment_orders)
    ? user.fulfilled_payment_orders.filter(Boolean)
    : [];
}

function addFulfilledPaymentOrder(user, orderId) {
  user.fulfilled_payment_orders = [...new Set([...fulfilledPaymentOrderIds(user), orderId])];
}

async function fulfillPaymentOrderUnlocked(orderId) {
  let order = (await readPaymentOrders()).find(item => item.id === orderId);
  if (!order) throw new Error('支付订单不存在。');
  if (order.status === 'COMPLETED') {
    const existing = (await findProxyAccount(
      order.user_id || accountRegistryId(order.registration)
    ));
    return { order, token: existing?.token || null };
  }
  if (order.payment_status !== 'PAID') {
    throw new Error('订单尚未支付。');
  }

  order = await updatePaymentOrder(orderId, current => ({
    ...current,
    status: 'FULFILLING',
    fulfillment_attempts: Number(current.fulfillment_attempts || 0) + 1,
    last_fulfillment_at: new Date().toISOString(),
    last_error: null
  }));

  const bundle = PAYMENT_BUNDLES[order.bundle_id];
  if (!bundle
      || bundle.amount_cny_fen !== order.bundle.amount_cny_fen
      || bundle.currency !== order.bundle.currency) {
    throw new Error('订单 bundle 快照校验失败。');
  }

  const targetUserId = order.kind === 'registration'
    ? accountRegistryId(order.registration)
    : order.user_id;
  const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
  if (!Array.isArray(proxyData.users)) proxyData.users = [];
  let proxyUser = proxyData.users.find(user => user.user_id === targetUserId);
  const proxyAlreadyApplied = proxyUser && fulfilledPaymentOrderIds(proxyUser).includes(order.id);

  if (order.kind === 'renewal' && (!proxyUser || !proxyUser.token)) {
    throw new Error('续费账户的现有 Token 不存在，无法自动续期。');
  }
  if (order.kind === 'registration' && proxyUser && !proxyAlreadyApplied) {
    throw new Error('该用户名已经开通过数据访问，请使用账户管理续费。');
  }

  if (!proxyAlreadyApplied) {
    if (!proxyUser) {
      proxyUser = {
        token: crypto.randomUUID(),
        user_id: targetUserId
      };
      proxyData.users.push(proxyUser);
    }
    const accounts = await readPortalJSON(USERS_FILE, []);
    const previous = accounts.find(user=>accountRegistryId(user)===targetUserId) || {};
    const granted=subscriptionPolicy.applyPurchase(proxyUser,previous,bundle,order.id,Date.now(),await readPaymentOrders());
    Object.assign(proxyUser,granted.principal);
    if (order.registration?.email) proxyUser.email = order.registration.email;
    addFulfilledPaymentOrder(proxyUser, order.id);

    const syncResult = await writeProxyUsersAndSyncAsync(proxyData);
    if (!syncResult.ok) {
      throw new Error(`数据服务注册表同步失败：${syncResult.message}`);
    }
  }

  const localUsers = (await readPortalJSON(USERS_FILE));
  const localIndex = localUsers.findIndex(user => accountRegistryId(user) === targetUserId);
  const previousLocalUser = localIndex >= 0 ? localUsers[localIndex] : null;
  if (order.kind === 'renewal' && !previousLocalUser) {
    throw new Error('本地账户记录不存在，无法自动续期。');
  }
  // Recovery after publication may find a legacy paid marker. Project its
  // existing clocks with completed-order evidence; never apply the purchase twice.
  const recovered=subscriptionPolicy.project(proxyUser,previousLocalUser || {},await readPaymentOrders());
  if (recovered.managed && JSON.stringify(recovered.principal)!==JSON.stringify(proxyUser)) {
    const index=proxyData.users.indexOf(proxyUser);proxyUser=recovered.principal;proxyData.users[index]=proxyUser;
    const sync=await writeProxyUsersAndSyncAsync(proxyData);
    if(!sync.ok) throw new Error('Recovered entitlement publication failed');
  }
  let localUser = {
    ...(previousLocalUser || {}),
    username: order.registration?.username || previousLocalUser?.username,
    phone: order.registration?.phone || previousLocalUser?.phone,
    email: order.registration?.email || previousLocalUser?.email,
    account_id: targetUserId,
    role: bundle.role,
    tier: bundle.tier,
    permissions: bundle.permissions,
    ...(bundle.mode ? { mode: bundle.mode } : {})
  };
  if (!bundle.mode) delete localUser.mode;
  const projection=subscriptionPolicy.project(proxyUser,localUser);
  localUser=projection.account;
  addFulfilledPaymentOrder(localUser, order.id);
  if (localIndex >= 0) localUsers[localIndex] = localUser;
  else localUsers.push(localUser);
  (await writePortalJSON(USERS_FILE, localUsers));

  if (order.kind === 'registration') {
    const pending = (await readPortalJSON(PENDING_FILE));
    const registration = pending.find(item => item.id === order.registration_id);
    if (!registration) throw new Error('注册记录不存在，无法完成自动开通。');
    registration.status = 'approved';
    registration.approved_at = new Date().toISOString();
    registration.payment_order_id = order.id;
    registration.payment_method = order.payment_method;
    delete registration.checkout_token_hash;
    (await writePortalJSON(PENDING_FILE, pending));
  }

  const completedAt = new Date().toISOString();
  order = await updatePaymentOrder(order.id, current => ({
    ...current,
    status: 'COMPLETED',
    completed_at: completedAt,
    ...(order.kind === 'registration' && { issued_token: proxyUser.token }),
    account: {
      user_id: targetUserId,
      role: bundle.role,
      tier: bundle.tier,
      mode: bundle.mode || null,
      expiry: proxyUser.subscriptions?.[bundle.tier==='china'?'china':'market']?.expires_at || proxyUser.expires_at,
      subscriptions: proxyUser.subscriptions || null,
      token_masked: maskToken(proxyUser.token),
      catalog_version: PRODUCT_CATALOG.version,
      catalog_sha256: PRODUCT_CATALOG_SHA256,
      capabilities: subscriptionPolicy.project(proxyUser,localUser).permissions || proxyUser.permissions
    }
  }));

  if (order.kind === 'registration') {
    await commerceStore.cancelSiblings(order, completedAt);
  }

  return { order, token: proxyUser.token };
}

async function fulfillPaymentOrder(orderId) {
  if (paymentFulfillmentLocks.has(orderId)) {
    return paymentFulfillmentLocks.get(orderId);
  }
  const promise = commerceStore.withFulfillment(orderId, () => portalStore.mutate(() => fulfillPaymentOrderUnlocked(orderId)))
    .catch(async error => {
      if (error.code === 'COMMERCE_BUSY') throw error;
      await updatePaymentOrder(orderId, current => current.status === 'COMPLETED' ? current : ({
        ...current,
        status: 'FAILED',
        last_error: error.message,
        failed_at: new Date().toISOString()
      }));
      throw error;
    })
    .finally(() => {
      paymentFulfillmentLocks.delete(orderId);
    });
  paymentFulfillmentLocks.set(orderId, promise);
  return promise;
}

async function confirmStripeSession(order, session) {
  // Keep legacy CNY Checkout Sessions fulfillable if they were created before
  // the CAD/USD card-pricing launch and complete after this deployment.
  const expectedCharge = order.provider_charge || {
    amount_minor: order.bundle.amount_cny_fen,
    currency: order.bundle.currency
  };
  const amountMatches = Number(session.amount_total) === Number(expectedCharge.amount_minor);
  const currencyMatches = String(session.currency || '').toUpperCase()
    === String(expectedCharge.currency || '').toUpperCase();
  const bundleMatches = session.metadata?.bundle_id === order.bundle_id
    && (session.metadata?.order_id || session.client_reference_id) === order.id
    && (!order.stripe_checkout_session_id || order.stripe_checkout_session_id === session.id);
  if (!amountMatches || !currencyMatches || !bundleMatches) {
    await updatePaymentOrder(order.id, current => ({
      ...current,
      status: 'MANUAL_REVIEW',
      payment_status: 'PAID_MISMATCH',
      paid_at: current.paid_at || new Date().toISOString(),
      provider_payment_id: session.payment_intent || session.id,
      stripe_checkout_session_id: session.id,
      last_error: 'Stripe 回调金额、币种或 bundle 与本地订单不一致，已阻止自动开通。'
    }));
    return { manual_review: true };
  }
  await updatePaymentOrder(order.id, current => ({
    ...current,
    payment_status: 'PAID',
    status: current.status === 'COMPLETED' ? 'COMPLETED' : 'PAID',
    paid_at: current.paid_at || new Date().toISOString(),
    provider_payment_id: session.payment_intent || session.id,
    stripe_checkout_session_id: session.id
  }));
  await fulfillPaymentOrder(order.id);
  return { confirmed: true };
}

async function handleStripeWebhook(req, res) {
  const webhookSecret = stripePaymentSetting('STRIPE_WEBHOOK_SECRET');
  if (!stripeSecretKey() || !webhookSecret) {
    return res.status(503).send('Stripe webhook is not configured.');
  }

  const signature = req.headers['stripe-signature'];
  let event;
  try {
    event = constructStripeWebhookEvent(req.body, signature, webhookSecret);
  } catch (error) {
    return res.status(400).send(`Invalid Stripe signature: ${error.message}`);
  }

  const session = event.data?.object;
  const orderId = session?.metadata?.order_id || session?.client_reference_id;
  if (!orderId) return res.json({ received: true });

  const order = (await readPaymentOrders()).find(item => item.id === orderId);
  if (!order || order.provider !== 'stripe_checkout') {
    return res.json({ received: true });
  }

  if (event.type === 'checkout.session.completed'
      || event.type === 'checkout.session.async_payment_succeeded') {
    if (session.payment_status !== 'paid' && session.payment_status !== 'no_payment_required') {
      return res.json({ received: true });
    }
    try {
      const result = await confirmStripeSession(order, session);
      if (result.manual_review) return res.json({ received: true, manual_review: true });
    } catch (_) {
      return res.status(500).json({ received: false, message: '支付已接收，开通将重试。' });
    }
  } else if (event.type === 'checkout.session.expired') {
    await updatePaymentOrder(order.id, current => current.payment_status === 'PAID'
      ? current
      : {
          ...current,
          status: 'CANCELLED',
          cancelled_at: new Date().toISOString(),
          last_error: 'Stripe Checkout session expired.'
        });
  }

  return res.json({ received: true });
}

function zpayCallbackPayload(req) {
  const payload = {};
  for (const source of [req.query || {}, req.body || {}]) {
    for (const [key, value] of Object.entries(source)) {
      if (Array.isArray(value)) throw new Error('Callback parameters must not be repeated.');
      const normalized = String(value || '');
      if (Object.hasOwn(payload, key) && payload[key] !== normalized) {
        throw new Error('Callback parameters conflict.');
      }
      payload[key] = normalized;
    }
  }
  return payload;
}

function zpayExpectedMoney(order) {
  const charge = order.provider_charge || {
    currency: order.bundle?.currency,
    amount_minor: order.bundle?.amount_cny_fen
  };
  if (String(charge.currency || '').toUpperCase() !== 'CNY'
      || !Number.isSafeInteger(Number(charge.amount_minor))) {
    return null;
  }
  return zpayMoney(Number(charge.amount_minor));
}

function zpayPaymentMatches(order, payload) {
  const expectedMoney = zpayExpectedMoney(order);
  const receivedMoney = String(payload.money || '');
  const receivedAmountFen = /^\d+(?:\.\d{1,2})?$/.test(receivedMoney)
    ? Math.round(Number(receivedMoney) * 100)
    : NaN;
  return Boolean(
    expectedMoney
    && payload.pid === zpayMerchantId()
    && payload.type === 'alipay'
    && payload.out_trade_no === order.id
    && payload.out_trade_no === (order.zpay_out_trade_no || order.id)
    && payload.name === order.zpay_subject
    && Number.isSafeInteger(receivedAmountFen)
    && receivedAmountFen === Number(order.provider_charge?.amount_minor)
  );
}

async function confirmZpayPayment(order, payload) {
  const sameProviderTransaction = (await readPaymentOrders()).find(item =>
    item.id !== order.id
    && item.provider === 'zpay'
    && item.provider_payment_id === payload.trade_no
  );
  if (sameProviderTransaction || !zpayPaymentMatches(order, payload)) {
    await updatePaymentOrder(order.id, current => ({
      ...current,
      status: 'MANUAL_REVIEW',
      payment_status: 'PAID_MISMATCH',
      paid_at: current.paid_at || new Date().toISOString(),
      provider_payment_id: payload.trade_no,
      zpay_trade_no: payload.trade_no,
      last_error: 'Z-Pay 回调的商户、订单、金额、名称或交易号与本地订单不一致，已阻止自动开通。'
    }));
    return { manual_review: true };
  }

  await updatePaymentOrder(order.id, current => ({
    ...current,
    payment_status: 'PAID',
    status: current.status === 'COMPLETED' ? 'COMPLETED' : 'PAID',
    paid_at: current.paid_at || new Date().toISOString(),
    provider_payment_id: payload.trade_no,
    zpay_trade_no: payload.trade_no
  }));
  await fulfillPaymentOrder(order.id);
  return { confirmed: true };
}

async function reconcilePayment(orderId) {
  return commerceStore.withPaymentCheck(orderId, async () => {
    const order = await commerceStore.get(orderId);
    if (!order || order.payment_status !== 'UNPAID') return;
    let response;
    if (order.provider === 'stripe_checkout' && stripeConfigured()) {
      if (!/^cs_[A-Za-z0-9_]+$/.test(order.stripe_checkout_session_id || '')) return;
      response = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(order.stripe_checkout_session_id)}`, {
        headers: { Authorization: `Bearer ${stripeSecretKey()}`, 'Stripe-Version': '2026-02-25.clover' },
        signal: AbortSignal.timeout(8000), redirect: 'error'
      });
      if (!response.ok) throw new Error('Payment status query failed');
      const session = await response.json();
      if (session.id !== order.stripe_checkout_session_id) throw new Error('Payment query identity mismatch');
      if (session.payment_status === 'paid') return confirmStripeSession(order, session);
      if (session.status === 'expired') {
        await updatePaymentOrder(order.id, current => current.payment_status !== 'UNPAID' ? current
          : { ...current, status: 'CANCELLED', cancelled_at: new Date().toISOString() });
      }
    } else if (order.provider === 'zpay' && zpayConfigured()) {
      const url = new URL('https://zpayz.cn/api.php');
      url.search = new URLSearchParams({ act: 'order', pid: zpayMerchantId(), key: zpayMerchantKey(), out_trade_no: order.id });
      response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
      if (!response.ok) throw new Error('Payment status query failed');
      const result = await response.json();
      if (Number(result.code) !== 1) return;
      if (Number(result.status) === 1) {
        const payload = Object.fromEntries(Object.entries(result).map(([key, value]) => [key, String(value ?? '')]));
        if (!payload.trade_no || !zpayPaymentMatches(order, payload)) throw new Error('Payment query binding mismatch');
        return confirmZpayPayment(order, payload);
      }
    }
  });
}

async function handleZpayNotification(req, res) {
  if (!zpayConfigured()) return res.status(503).send('fail');

  let payload;
  try {
    payload = zpayCallbackPayload(req);
  } catch {
    return res.status(400).send('fail');
  }
  if (!payload.sign || !safeEqual(payload.sign, zpaySignature(payload, zpayMerchantKey()))) {
    return res.status(400).send('fail');
  }
  if (payload.trade_status !== 'TRADE_SUCCESS') return res.send('success');
  if (!payload.out_trade_no || !payload.trade_no) return res.status(400).send('fail');

  const order = (await readPaymentOrders()).find(item => item.id === payload.out_trade_no);
  if (!order || order.provider !== 'zpay') return res.send('success');

  try {
    await confirmZpayPayment(order, payload);
  } catch (_) {
    return res.status(500).send('fail');
  }
  return res.send('success');
}

function getNewYorkMarketClock(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now).reduce((acc, part) => {
    acc[part.type] = part.value;
    return acc;
  }, {});
  const weekday = parts.weekday;
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const minutes = hour * 60 + minute;
  const isWeekday = !['Sat', 'Sun'].includes(weekday);
  const regularSession = isWeekday && minutes >= 9 * 60 + 30 && minutes < 16 * 60;
  return {
    is_open: isWeekday,
    regular_session: regularSession,
    weekend_closed: !isWeekday,
    market_state: isWeekday ? 'quote_driven' : 'weekend_closed',
    timezone: 'America/New_York',
    timestamp: now.toISOString(),
    note: 'Simulator hard-closes weekends only. Weekday fills are quote/liquidity driven so extended and overnight sessions can fill when executable quotes are available.'
  };
}

function firstFiniteNumber(...values) {
  for (const value of values) {
    const n = Number(value);
    if (Number.isFinite(n) && n > 0) return n;
  }
  return null;
}

function extractFirstFiniteByKey(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  const wanted = new Set(keys.map(k => String(k).toLowerCase()));
  for (const [key, value] of Object.entries(obj)) {
    if (wanted.has(String(key).toLowerCase())) {
      const n = firstFiniteNumber(value);
      if (n !== null) return n;
    }
  }
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      const nested = extractFirstFiniteByKey(value, keys, depth + 1);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function extractFirstTimestampByKey(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  const wanted = new Set(keys.map(k => String(k).toLowerCase()));
  for (const [key, value] of Object.entries(obj)) {
    if (wanted.has(String(key).toLowerCase())) {
      const date = new Date(value);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
  }
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      const nested = extractFirstTimestampByKey(value, keys, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

function extractSubscriptionHint(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  const keys = new Set([
    'active_subscription', 'active_subs', 'subscription_active', 'subscriptions_active',
    'ws_active', 'stream_active', 'boat_active', 'boats_active', 'feed_active', 'is_active'
  ]);
  for (const [key, value] of Object.entries(obj)) {
    const normalized = String(key).toLowerCase();
    if (keys.has(normalized)) {
      if (typeof value === 'boolean') return value;
      if (typeof value === 'number') return value > 0;
      if (typeof value === 'string') {
        if (/^(true|active|ok|open|subscribed|yes|1)$/i.test(value)) return true;
        if (/^(false|inactive|closed|stale|no|0)$/i.test(value)) return false;
      }
    }
  }
  for (const value of Object.values(obj)) {
    if (value && typeof value === 'object') {
      const nested = extractSubscriptionHint(value, depth + 1);
      if (nested !== null) return nested;
    }
  }
  return null;
}

function pickQuoteRoot(data, symbol) {
  const sym = String(symbol || '').toUpperCase();
  const candidates = [
    data?.quote,
    data?.latestQuote,
    data?.latest_quote,
    data?.snapshot?.latestQuote,
    data?.snapshot?.latest_quote,
    data?.snapshots?.[sym]?.latestQuote,
    data?.snapshots?.[sym]?.latest_quote,
    data?.quotes?.[sym],
    Array.isArray(data?.quotes) ? data.quotes[0] : null,
    Array.isArray(data?.data) ? data.data[0] : null,
    data?.[sym]?.latestQuote,
    data?.[sym],
    data
  ];
  return candidates.find(v => v && typeof v === 'object') || {};
}

function normalizeSimulatorQuote(data, symbol) {
  const root = pickQuoteRoot(data, symbol);
  const bid = firstFiniteNumber(
    root.bp, root.bid_price, root.bidPrice, root.bid,
    extractFirstFiniteByKey(root, ['bp', 'bid_price', 'bidPrice', 'bid'])
  );
  const ask = firstFiniteNumber(
    root.ap, root.ask_price, root.askPrice, root.ask,
    extractFirstFiniteByKey(root, ['ap', 'ask_price', 'askPrice', 'ask'])
  );
  const last = firstFiniteNumber(
    root.price, root.p, root.last_price, root.lastPrice, root.last, root.close,
    extractFirstFiniteByKey(root, ['price', 'p', 'last_price', 'lastPrice', 'last', 'close'])
  );
  const timestamp = extractFirstTimestampByKey(root, ['t', 'timestamp', 'time', 'updated_at', 'updatedAt', 'last_updated', 'lastUpdated']);
  const ageMs = timestamp ? Date.now() - new Date(timestamp).getTime() : null;
  const stale = ageMs !== null ? ageMs > 5 * 60 * 1000 : null;
  return {
    symbol: String(symbol || '').toUpperCase(),
    bid,
    ask,
    last,
    timestamp,
    age_ms: ageMs,
    stale,
    subscription_active: extractSubscriptionHint(data) ?? extractSubscriptionHint(root),
    source: data?.source || data?.provider || 'leandata-realtime'
  };
}

async function fetchSimulatorLiquidity({ token, symbol, assetClass, args = {} }) {
  if (assetClass === 'crypto') {
    return {
      quote: {
        symbol,
        bid: null,
        ask: null,
        last: firstFiniteNumber(args.simulated_price, args.limit_price, 100),
        timestamp: new Date().toISOString(),
        stale: false,
        subscription_active: true,
        source: 'simulator-crypto'
      }
    };
  }
  const REST = 'https://api.leandata.uk';
  const RT = 'https://rt-api.leandata.uk';
  const url = assetClass === 'option'
    ? `${REST}/v1/options/snapshots/quote`
    : `${RT}/v1/stocks/latest/quote`;
  const payload = assetClass === 'option'
    ? { ...args, symbol, symbols: args.symbols || symbol }
    : { symbol, feed: args.feed || args.data_feed || args.feed_name || 'iex' };
  const data = await postLeandataJson(token, url, payload);
  return { quote: normalizeSimulatorQuote(data, symbol), raw_status: data?.status };
}

function decideSimulatorFill({ assetClass, orderType, side, limitPrice, simulatedPrice, liquidity }) {
  const clock = getNewYorkMarketClock();
  if (assetClass !== 'crypto' && clock.weekend_closed) {
    return { fill: false, status: 'accepted', clock, price: null, reason: 'weekend_closed', quote: liquidity?.quote || null };
  }

  const quote = liquidity?.quote || {};
  const executablePrice = side === 'buy'
    ? firstFiniteNumber(quote.ask, quote.last, simulatedPrice)
    : firstFiniteNumber(quote.bid, quote.last, simulatedPrice);

  if (assetClass !== 'crypto' && side === 'buy' && !quote.ask && !quote.last) {
    return { fill: false, status: 'accepted', clock, price: null, reason: 'no_executable_ask', quote };
  }
  if (assetClass !== 'crypto' && side === 'sell' && !quote.bid && !quote.last) {
    return { fill: false, status: 'accepted', clock, price: null, reason: 'no_executable_bid', quote };
  }

  if (orderType === 'market') {
    return { fill: true, status: 'filled', clock, price: executablePrice, reason: quote.stale ? 'marketable_quote_stale' : 'marketable_quote', quote };
  }
  if (orderType === 'limit') {
    const referencePrice = side === 'buy'
      ? firstFiniteNumber(quote.ask, quote.last, simulatedPrice)
      : firstFiniteNumber(quote.bid, quote.last, simulatedPrice);
    const marketable = side === 'buy'
      ? Number(limitPrice) >= Number(referencePrice)
      : Number(limitPrice) <= Number(referencePrice);
    return {
      fill: marketable,
      status: marketable ? 'filled' : 'accepted',
      clock,
      price: marketable ? referencePrice : null,
      reason: marketable ? (quote.stale ? 'limit_crossed_quote_stale' : 'limit_crossed_quote') : 'limit_not_marketable',
      quote
    };
  }
  return { fill: false, status: 'accepted', clock, price: null, reason: 'order_type_waiting_for_trigger', quote };
}

// ============================================================
// MCP: Alpaca-style paper simulator facade
// ============================================================

const MCP_PAPER_DIR = path.join(DATA_DIR, 'mcp-paper', 'accounts');
const MCP_WATCHLIST_DIR = path.join(DATA_DIR, 'mcp-paper', 'watchlists');
const MCP_AUDIT_DIR = path.join(DATA_DIR, 'mcp-paper', 'audit');

function mcpJsonRpc(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function mcpJsonRpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } };
}

function mcpTextResult(payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text }],
    structuredContent: typeof payload === 'string' ? { message: payload } : payload
  };
}

async function resolveMcpPrincipal(req) {
  const auth = req.headers.authorization;
  const match = typeof auth === 'string' ? auth.match(/^Bearer\s+(\S+)$/i) : null;
  const token = match ? match[1] : '';
  if (!token) return null;

  const registry = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
  const user = (registry.users || []).find(u => u.token === token);
  if (!user) return null;

  const expiry = user.expires_at ? new Date(user.expires_at) : null;
  if (!subscriptionPolicy.isActive(user)) {
    return { expired: true, user, token };
  }
  return { expired: false, user, token };
}

function legacyPaperUserId(userId) {
  return String(userId || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120);
}

function safePaperUserId(userId) {
  return `u-${crypto.createHash('sha256').update(String(userId || 'unknown')).digest('hex')}`;
}

function paperAccountPath(userId) {
  return path.join(MCP_PAPER_DIR, `${safePaperUserId(userId)}.json`);
}

function watchlistPath(userId) {
  return path.join(MCP_WATCHLIST_DIR, `${safePaperUserId(userId)}.json`);
}

function migrateLegacyMcpState(directory, userId, targetFile) {
  const legacyFile = path.join(directory, `${legacyPaperUserId(userId)}.json`);
  if (fs.existsSync(targetFile) || !fs.existsSync(legacyFile)) return;

  const legacyState = readJSON(legacyFile, null);
  if (!legacyState || legacyState.user_id !== userId) return;

  try {
    fs.renameSync(legacyFile, targetFile);
  } catch (err) {
    console.error('[MCP state] migration failed:', err.message);
  }
}

function defaultPaperAccount(userId) {
  const now = new Date().toISOString();
  return {
    user_id: userId,
    currency: 'USD',
    cash: 100000,
    buying_power: 100000,
    equity: 100000,
    initial_equity: 100000,
    positions: [],
    orders: [],
    created_at: now,
    updated_at: now
  };
}

function readPaperAccount(userId) {
  fs.mkdirSync(MCP_PAPER_DIR, { recursive: true });
  const file = paperAccountPath(userId);
  migrateLegacyMcpState(MCP_PAPER_DIR, userId, file);
  if (!fs.existsSync(file)) {
    const account = defaultPaperAccount(userId);
    writeJSON(file, account);
    return account;
  }
  return readJSON(file, defaultPaperAccount(userId));
}

function defaultWatchlistBook(userId) {
  const now = new Date().toISOString();
  return {
    user_id: userId,
    watchlists: [
      {
        id: 'default',
        name: 'Default Universe',
        symbols: [],
        created_at: now,
        updated_at: now
      }
    ],
    created_at: now,
    updated_at: now
  };
}

function readWatchlists(userId) {
  fs.mkdirSync(MCP_WATCHLIST_DIR, { recursive: true });
  const file = watchlistPath(userId);
  migrateLegacyMcpState(MCP_WATCHLIST_DIR, userId, file);
  if (!fs.existsSync(file)) {
    const book = defaultWatchlistBook(userId);
    writeJSON(file, book);
    return book;
  }
  const book = readJSON(file, defaultWatchlistBook(userId));
  if (!Array.isArray(book.watchlists) || book.watchlists.length === 0) {
    book.watchlists = defaultWatchlistBook(userId).watchlists;
  }
  return book;
}

function writeWatchlists(book) {
  book.updated_at = new Date().toISOString();
  for (const list of book.watchlists || []) {
    list.updated_at = list.updated_at || book.updated_at;
    list.symbols = Array.from(new Set((list.symbols || []).map(s => String(s).trim().toUpperCase()).filter(Boolean))).sort();
  }
  writeJSON(watchlistPath(book.user_id), book);
}

function findWatchlist(book, watchlistIdOrName = 'default') {
  const key = String(watchlistIdOrName || 'default').trim();
  return (book.watchlists || []).find(w => w.id === key || w.name === key) || null;
}

function assertSymbolInUniverse(userId, symbol) {
  const cleanSymbol = String(symbol || '').trim().toUpperCase();
  const book = readWatchlists(userId);
  const inUniverse = (book.watchlists || []).some(w => (w.symbols || []).includes(cleanSymbol));
  if (!inUniverse) {
    throw new Error(`${cleanSymbol} is not in your MCP watchlist/universe. Call alpaca_add_asset_to_watchlist first.`);
  }
}

function appendMcpAudit(userId, entry) {
  try {
    fs.mkdirSync(MCP_AUDIT_DIR, { recursive: true });
    const file = path.join(MCP_AUDIT_DIR, `${safePaperUserId(userId)}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({
      ts: new Date().toISOString(),
      user_id: userId,
      ...entry
    }) + '\n');
  } catch (err) {
    console.error('[MCP audit] write failed:', err.message);
  }
}

function summarizeMcpResult(payload) {
  if (!payload || typeof payload !== 'object') return { type: typeof payload };
  if (Array.isArray(payload)) return { type: 'array', count: payload.length };
  const summary = {};
  for (const [key, value] of Object.entries(payload).slice(0, 8)) {
    if (Array.isArray(value)) summary[key] = { type: 'array', count: value.length };
    else if (value && typeof value === 'object') summary[key] = { type: 'object', keys: Object.keys(value).slice(0, 8) };
    else summary[key] = value;
  }
  return summary;
}

function cleanMcpArgs(args = {}) {
  const clone = JSON.parse(JSON.stringify(args || {}));
  for (const key of Object.keys(clone)) {
    if (/token|secret|key|authorization/i.test(key)) clone[key] = '[redacted]';
  }
  return clone;
}

async function postLeandataJson(token, url, payload = {}) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify({ ...payload, token })
  });
  const text = await resp.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch (_) { data = { raw: text }; }
  if (!resp.ok) {
    const message = data.error || data.message || `Leandata proxy returned HTTP ${resp.status}`;
    const err = new Error(message);
    err.status = resp.status;
    err.data = data;
    throw err;
  }
  return data;
}

function firstSymbolArg(args = {}) {
  return args.symbol || args.underlying_symbol || args.underlying || args.ticker || args.symbols?.[0] || '';
}

function assertMcpUniverseForArgs(userId, args = {}) {
  const symbols = [];
  if (Array.isArray(args.symbols)) symbols.push(...args.symbols);
  const first = firstSymbolArg(args);
  if (first) symbols.push(first);
  for (const raw of symbols) {
    const symbol = String(raw || '').trim().toUpperCase();
    if (symbol) assertSymbolInUniverse(userId, symbol);
  }
}

function writePaperAccount(account) {
  account.updated_at = new Date().toISOString();
  account.equity = Number(account.cash || 0) + (account.positions || []).reduce((sum, p) => {
    return sum + Number(p.market_value || 0);
  }, 0);
  account.buying_power = Math.max(0, Number(account.cash || 0));
  writeJSON(paperAccountPath(account.user_id), account);
}

function updatePaperPosition(account, symbol, side, qty, price) {
  const cleanSymbol = String(symbol || '').trim().toUpperCase();
  const cleanQty = Number(qty);
  const cleanPrice = Number(price);
  if (!cleanSymbol) throw new Error('symbol is required');
  if (!Number.isFinite(cleanQty) || cleanQty <= 0) throw new Error('qty must be a positive number');
  if (!Number.isFinite(cleanPrice) || cleanPrice <= 0) throw new Error('price must be a positive number');

  const signedQty = side === 'sell' ? -cleanQty : cleanQty;
  const positions = account.positions || [];
  let position = positions.find(p => p.symbol === cleanSymbol);
  if (!position) {
    position = {
      symbol: cleanSymbol,
      asset_class: 'us_equity',
      qty: 0,
      avg_entry_price: cleanPrice,
      market_price: cleanPrice,
      market_value: 0,
      unrealized_pl: 0,
      side: 'long'
    };
    positions.push(position);
  }

  const oldQty = Number(position.qty || 0);
  const newQty = oldQty + signedQty;
  const oldCost = oldQty * Number(position.avg_entry_price || cleanPrice);

  account.cash = Number(account.cash || 0) - signedQty * cleanPrice;

  if (Math.abs(newQty) < 1e-9) {
    account.positions = positions.filter(p => p.symbol !== cleanSymbol);
    return;
  }

  if (Math.sign(oldQty) === Math.sign(newQty) && Math.sign(oldQty) === Math.sign(signedQty)) {
    position.avg_entry_price = Math.abs((oldCost + signedQty * cleanPrice) / newQty);
  } else if (Math.sign(oldQty) !== Math.sign(newQty)) {
    position.avg_entry_price = cleanPrice;
  }
  position.qty = newQty;
  position.market_price = cleanPrice;
  position.market_value = newQty * cleanPrice;
  position.unrealized_pl = (cleanPrice - Number(position.avg_entry_price || cleanPrice)) * newQty;
  position.side = newQty >= 0 ? 'long' : 'short';
}

const ALPACA_PAPER_TOOLS = [
  {
    name: 'alpaca_get_watchlists',
    description: 'List this user MCP watchlists. Watchlists act as the allowed universe for paper trading and data tools.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'alpaca_create_watchlist',
    description: 'Create a user watchlist/universe. Symbols added here are allowed for later MCP operations.',
    inputSchema: {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string' },
        symbols: { type: 'array', items: { type: 'string' }, default: [] }
      },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_add_asset_to_watchlist',
    description: 'Add a symbol to a watchlist/universe. Paper trading and data tools require symbols to be in a watchlist first.',
    inputSchema: {
      type: 'object',
      required: ['symbol'],
      properties: {
        symbol: { type: 'string' },
        watchlist_id: { type: 'string', default: 'default' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_remove_asset_from_watchlist',
    description: 'Remove a symbol from a watchlist/universe.',
    inputSchema: {
      type: 'object',
      required: ['symbol'],
      properties: {
        symbol: { type: 'string' },
        watchlist_id: { type: 'string', default: 'default' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_get_watchlist_assets',
    description: 'List symbols in a watchlist/universe.',
    inputSchema: {
      type: 'object',
      properties: { watchlist_id: { type: 'string', default: 'default' } },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_paper_get_account',
    description: 'Get the current isolated Leandata paper account. This never connects to a real Alpaca trading account.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'alpaca_paper_get_positions',
    description: 'List simulated paper positions for this Leandata user.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'alpaca_paper_get_orders',
    description: 'List simulated paper orders for this Leandata user.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['all', 'open', 'closed', 'filled', 'canceled'], default: 'all' },
        limit: { type: 'number', minimum: 1, maximum: 200, default: 50 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_paper_place_order',
    description: 'Place a simulated stock paper order. The symbol must first be added to a watchlist/universe. Orders are quote-driven: weekends are closed; weekday extended/overnight sessions can fill when Leandata realtime bid/ask is executable. No real Alpaca order is sent.',
    inputSchema: {
      type: 'object',
      required: ['symbol', 'side', 'qty'],
      properties: {
        symbol: { type: 'string', description: 'US equity symbol, for example AAPL.' },
        side: { type: 'string', enum: ['buy', 'sell'] },
        qty: { type: 'number', exclusiveMinimum: 0 },
        type: { type: 'string', enum: ['market', 'limit'], default: 'market' },
        time_in_force: { type: 'string', enum: ['day', 'gtc', 'ioc', 'fok'], default: 'day' },
        limit_price: { type: 'number', exclusiveMinimum: 0 },
        simulated_price: { type: 'number', exclusiveMinimum: 0, description: 'Fallback simulation price used only when realtime quote price is unavailable.' },
        extended_hours: { type: 'boolean', default: false, description: 'Accepted for Alpaca compatibility; simulator fill logic is quote-driven and can use extended/overnight quotes on weekdays.' },
        client_order_id: { type: 'string' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_paper_cancel_order',
    description: 'Cancel a simulated order if it has not filled. Immediate-fill simulator orders are returned unchanged with status filled.',
    inputSchema: {
      type: 'object',
      required: ['order_id'],
      properties: { order_id: { type: 'string' } },
      additionalProperties: false
    }
  },
  {
    name: 'alpaca_paper_reset_account',
    description: 'Reset this user paper account to 100,000 USD cash. This affects only the simulator ledger.',
    inputSchema: {
      type: 'object',
      properties: { confirm: { type: 'boolean', description: 'Must be true.' } },
      required: ['confirm'],
      additionalProperties: false
    }
  }
];

const STRING_FILTER_SCHEMA = { type: 'object', properties: {}, additionalProperties: true };
const SYMBOL_SCHEMA = {
  type: 'object',
  required: ['symbol'],
  properties: { symbol: { type: 'string' } },
  additionalProperties: true
};

const ALPACA_FULL_TOOLS = [
  // Account & Portfolio
  ['get_account_info', 'Balance, margin, and simulated account status.', {}],
  ['get_account_config', 'Trading restrictions, margin settings, and PDT-style simulator config.', {}],
  ['update_account_config', 'Update simulated account configuration settings.', STRING_FILTER_SCHEMA],
  ['get_portfolio_history', 'Simulated equity and P/L over time.', STRING_FILTER_SCHEMA],
  ['get_account_activities', 'Simulator fills, dividends, transfers, and account activities.', STRING_FILTER_SCHEMA],
  ['get_account_activities_by_type', 'Simulator activities filtered by type.', { type: 'object', required: ['activity_type'], properties: { activity_type: { type: 'string' } }, additionalProperties: true }],

  // Trading
  ['get_orders', 'Retrieve simulated orders with filters.', STRING_FILTER_SCHEMA],
  ['get_order_by_id', 'Get a simulated order by ID.', { type: 'object', required: ['order_id'], properties: { order_id: { type: 'string' } }, additionalProperties: false }],
  ['get_order_by_client_id', 'Get a simulated order by client order ID.', { type: 'object', required: ['client_order_id'], properties: { client_order_id: { type: 'string' } }, additionalProperties: false }],
  ['replace_order_by_id', 'Replace an existing open simulated order.', STRING_FILTER_SCHEMA],
  ['cancel_order_by_id', 'Cancel a specific simulated order.', { type: 'object', required: ['order_id'], properties: { order_id: { type: 'string' } }, additionalProperties: false }],
  ['cancel_all_orders', 'Cancel all open simulated orders.', {}],
  ['place_stock_order', 'Stocks/ETFs paper order. Symbol must be in watchlist/universe first.', STRING_FILTER_SCHEMA],
  ['place_crypto_order', 'Crypto paper order. Symbol must be in watchlist/universe first.', STRING_FILTER_SCHEMA],
  ['place_option_order', 'Options paper order. Underlying must be in watchlist/universe first.', STRING_FILTER_SCHEMA],

  // Positions
  ['get_all_positions', 'All current simulated positions.', {}],
  ['get_open_position', 'Details for a specific simulated position.', SYMBOL_SCHEMA],
  ['close_position', 'Close a specific simulated position.', SYMBOL_SCHEMA],
  ['close_all_positions', 'Liquidate entire simulated portfolio.', {}],
  ['exercise_options_position', 'Simulated exercise instruction for an option position.', SYMBOL_SCHEMA],
  ['do_not_exercise_options_position', 'Simulated do-not-exercise instruction for an option position.', SYMBOL_SCHEMA],

  // Watchlists
  ['create_watchlist', 'Create a new watchlist/universe.', { type: 'object', required: ['name'], properties: { name: { type: 'string' }, symbols: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
  ['get_watchlists', 'List all watchlists/universes.', {}],
  ['get_watchlist_by_id', 'Get a specific watchlist/universe.', { type: 'object', required: ['watchlist_id'], properties: { watchlist_id: { type: 'string' } }, additionalProperties: false }],
  ['update_watchlist_by_id', 'Update a watchlist name and/or symbols.', STRING_FILTER_SCHEMA],
  ['delete_watchlist_by_id', 'Delete a watchlist/universe.', { type: 'object', required: ['watchlist_id'], properties: { watchlist_id: { type: 'string' } }, additionalProperties: false }],
  ['add_asset_to_watchlist_by_id', 'Add an asset to a watchlist/universe.', { type: 'object', required: ['symbol'], properties: { symbol: { type: 'string' }, watchlist_id: { type: 'string', default: 'default' } }, additionalProperties: false }],
  ['remove_asset_from_watchlist_by_id', 'Remove an asset from a watchlist/universe.', { type: 'object', required: ['symbol'], properties: { symbol: { type: 'string' }, watchlist_id: { type: 'string', default: 'default' } }, additionalProperties: false }],

  // Assets & Market Info
  ['get_all_assets', 'List assets with optional filtering.', STRING_FILTER_SCHEMA],
  ['get_asset', 'Detailed info for a specific asset.', SYMBOL_SCHEMA],
  ['get_option_contracts', 'ThetaData-backed option contracts for underlying symbols.', STRING_FILTER_SCHEMA],
  ['get_option_contract', 'Single option contract by symbol or ID.', STRING_FILTER_SCHEMA],
  ['get_calendar', 'Market calendar for a date range.', STRING_FILTER_SCHEMA],
  ['get_clock', 'Current market status and next open/close.', {}],
  ['get_corporate_action_announcements', 'Corporate action announcements.', STRING_FILTER_SCHEMA],
  ['get_corporate_action_announcement', 'Single announcement by ID.', STRING_FILTER_SCHEMA],

  // Stock Data
  ['get_stock_bars', 'Historical OHLCV bars from Leandata stock data.', STRING_FILTER_SCHEMA],
  ['get_stock_quotes', 'Historical bid/ask quotes from Leandata stock data.', STRING_FILTER_SCHEMA],
  ['get_stock_trades', 'Historical trades from Leandata stock data.', STRING_FILTER_SCHEMA],
  ['get_stock_latest_bar', 'Latest stock minute bar.', SYMBOL_SCHEMA],
  ['get_stock_latest_quote', 'Latest stock quote.', SYMBOL_SCHEMA],
  ['get_stock_latest_trade', 'Latest stock trade.', SYMBOL_SCHEMA],
  ['get_stock_snapshot', 'Comprehensive stock snapshot.', SYMBOL_SCHEMA],
  ['get_most_active_stocks', 'Most active stocks by volume/trade count.', STRING_FILTER_SCHEMA],
  ['get_market_movers', 'Top gainers and losers.', STRING_FILTER_SCHEMA],

  // Crypto Data
  ['get_crypto_bars', 'Historical crypto OHLCV bars.', STRING_FILTER_SCHEMA],
  ['get_crypto_quotes', 'Historical crypto quotes.', STRING_FILTER_SCHEMA],
  ['get_crypto_trades', 'Historical crypto trades.', STRING_FILTER_SCHEMA],
  ['get_crypto_latest_bar', 'Latest crypto minute bar.', SYMBOL_SCHEMA],
  ['get_crypto_latest_quote', 'Latest crypto quote.', SYMBOL_SCHEMA],
  ['get_crypto_latest_trade', 'Latest crypto trade.', SYMBOL_SCHEMA],
  ['get_crypto_snapshot', 'Comprehensive crypto snapshot.', SYMBOL_SCHEMA],
  ['get_crypto_latest_orderbook', 'Latest crypto orderbook from Leandata.', SYMBOL_SCHEMA],

  // Options Data + ThetaData
  ['get_option_bars', 'ThetaData-backed historical option OHLCV bars.', STRING_FILTER_SCHEMA],
  ['get_option_trades', 'ThetaData-backed historical option trades.', STRING_FILTER_SCHEMA],
  ['get_option_latest_trade', 'Latest option trade when available.', STRING_FILTER_SCHEMA],
  ['get_option_latest_quote', 'Latest option quote with bid/ask and exchange info when available.', STRING_FILTER_SCHEMA],
  ['get_option_snapshot', 'ThetaData/Leandata option snapshot with Greeks and IV when available.', STRING_FILTER_SCHEMA],
  ['get_option_chain', 'ThetaData-backed full option chain for an underlying.', STRING_FILTER_SCHEMA],
  ['get_option_exchange_codes', 'Option exchange code to name mapping.', {}],

  // Corporate Actions, News, Fixed Income, Index, Locates
  ['get_corporate_actions', 'Corporate action announcements from market data.', STRING_FILTER_SCHEMA],
  ['get_news', 'News articles for stocks and crypto.', STRING_FILTER_SCHEMA],
  ['get_fixed_income_latest_quotes', 'Latest fixed income quotes by ISIN when available.', STRING_FILTER_SCHEMA],
  ['get_index_latest_values', 'Latest market index values when available.', STRING_FILTER_SCHEMA],
  ['get_index_values', 'Historical market index values when available.', STRING_FILTER_SCHEMA],
  ['get_locates', 'Simulator locate requests filtered by status, symbol, or date.', STRING_FILTER_SCHEMA],
  ['create_locate', 'Create a simulated locate request for a short sale.', STRING_FILTER_SCHEMA],
  ['get_locate', 'Get a single simulated locate request by ID.', STRING_FILTER_SCHEMA],
  ['get_locate_quotes', 'Get simulated locate availability and pricing for symbols.', STRING_FILTER_SCHEMA],
].map(([name, description, inputSchema]) => ({
  name,
  description,
  inputSchema: inputSchema && Object.keys(inputSchema).length ? inputSchema : { type: 'object', properties: {}, additionalProperties: false }
}));

const LEGACY_TOOL_ALIASES = {
  alpaca_paper_get_account: 'get_account_info',
  alpaca_paper_get_positions: 'get_all_positions',
  alpaca_paper_get_orders: 'get_orders',
  alpaca_paper_place_order: 'place_stock_order',
  alpaca_paper_cancel_order: 'cancel_order_by_id',
  alpaca_paper_reset_account: 'reset_paper_account',
  alpaca_get_watchlists: 'get_watchlists',
  alpaca_create_watchlist: 'create_watchlist',
  alpaca_add_asset_to_watchlist: 'add_asset_to_watchlist_by_id',
  alpaca_remove_asset_from_watchlist: 'remove_asset_from_watchlist_by_id',
  alpaca_get_watchlist_assets: 'get_watchlist_by_id'
};

const ALL_MCP_TOOLS = [
  ...ALPACA_FULL_TOOLS,
  {
    name: 'reset_paper_account',
    description: 'Reset this user paper account to 100,000 USD cash.',
    inputSchema: { type: 'object', required: ['confirm'], properties: { confirm: { type: 'boolean' } }, additionalProperties: false }
  },
  ...ALPACA_PAPER_TOOLS,
];

async function callAlpacaPaperTool(user, name, args = {}, token = '') {
  const userId = user.user_id || user.username || 'unknown';
  const account = readPaperAccount(userId);
  name = LEGACY_TOOL_ALIASES[name] || name;

  if (name === 'get_watchlists') {
    return readWatchlists(userId);
  }

  if (name === 'create_watchlist') {
    const cleanName = String(args.name || '').trim();
    if (!cleanName) throw new Error('name is required');
    const book = readWatchlists(userId);
    const existing = findWatchlist(book, cleanName);
    if (existing) return { watchlist: existing, created: false };

    const now = new Date().toISOString();
    const watchlist = {
      id: crypto.randomUUID(),
      name: cleanName,
      symbols: Array.from(new Set((args.symbols || []).map(s => String(s).trim().toUpperCase()).filter(Boolean))).sort(),
      created_at: now,
      updated_at: now
    };
    book.watchlists.push(watchlist);
    writeWatchlists(book);
    return { watchlist, created: true };
  }

  if (name === 'add_asset_to_watchlist_by_id') {
    const symbol = String(args.symbol || '').trim().toUpperCase();
    if (!symbol) throw new Error('symbol is required');
    const book = readWatchlists(userId);
    const watchlist = findWatchlist(book, args.watchlist_id || 'default');
    if (!watchlist) throw new Error('watchlist not found');
    watchlist.symbols = Array.from(new Set([...(watchlist.symbols || []), symbol])).sort();
    watchlist.updated_at = new Date().toISOString();
    writeWatchlists(book);
    return { watchlist, symbol, added: true };
  }

  if (name === 'remove_asset_from_watchlist_by_id') {
    const symbol = String(args.symbol || '').trim().toUpperCase();
    if (!symbol) throw new Error('symbol is required');
    const book = readWatchlists(userId);
    const watchlist = findWatchlist(book, args.watchlist_id || 'default');
    if (!watchlist) throw new Error('watchlist not found');
    watchlist.symbols = (watchlist.symbols || []).filter(s => s !== symbol);
    watchlist.updated_at = new Date().toISOString();
    writeWatchlists(book);
    return { watchlist, symbol, removed: true };
  }

  if (name === 'get_watchlist_by_id') {
    const book = readWatchlists(userId);
    const watchlist = findWatchlist(book, args.watchlist_id || 'default');
    if (!watchlist) throw new Error('watchlist not found');
    return { watchlist };
  }

  if (name === 'update_watchlist_by_id') {
    const book = readWatchlists(userId);
    const watchlist = findWatchlist(book, args.watchlist_id || 'default');
    if (!watchlist) throw new Error('watchlist not found');
    if (args.name) watchlist.name = String(args.name).trim();
    if (Array.isArray(args.symbols)) watchlist.symbols = args.symbols.map(s => String(s).trim().toUpperCase()).filter(Boolean);
    watchlist.updated_at = new Date().toISOString();
    writeWatchlists(book);
    return { watchlist };
  }

  if (name === 'delete_watchlist_by_id') {
    const key = String(args.watchlist_id || '').trim();
    if (!key || key === 'default') throw new Error('default watchlist cannot be deleted');
    const book = readWatchlists(userId);
    const before = book.watchlists.length;
    book.watchlists = book.watchlists.filter(w => w.id !== key && w.name !== key);
    writeWatchlists(book);
    return { deleted: before !== book.watchlists.length, watchlists: book.watchlists };
  }

  if (name === 'get_account_info') {
    return {
      account: {
        user_id: account.user_id,
        status: 'ACTIVE',
        trading_blocked: false,
        transfers_blocked: true,
        account_blocked: false,
        currency: account.currency,
        cash: account.cash,
        buying_power: account.buying_power,
        equity: account.equity,
        initial_equity: account.initial_equity,
        paper_only: true,
        broker: 'leandata-paper-simulator'
      }
    };
  }

  if (name === 'get_account_config') {
    return {
      config: {
        paper_only: true,
        trade_confirm_email: 'none',
        no_shorting: false,
        suspend_trade: false,
        fractional_trading: true,
        max_margin_multiplier: '1',
        pdt_check: 'simulated',
        universe_required: true
      }
    };
  }

  if (name === 'get_clock') {
    return getNewYorkMarketClock();
  }

  if (name === 'update_account_config') {
    account.config = { ...(account.config || {}), ...args, updated_at: new Date().toISOString() };
    writePaperAccount(account);
    return { config: account.config };
  }

  if (name === 'get_portfolio_history') {
    return {
      portfolio_history: {
        timestamp: [account.updated_at || account.created_at],
        equity: [account.equity],
        profit_loss: [Number(account.equity || 0) - Number(account.initial_equity || 100000)],
        profit_loss_pct: [(Number(account.equity || 0) - Number(account.initial_equity || 100000)) / Number(account.initial_equity || 100000)],
        paper_only: true
      }
    };
  }

  if (name === 'get_account_activities' || name === 'get_account_activities_by_type') {
    const activities = (account.orders || []).map(o => ({
      id: o.id,
      activity_type: 'FILL',
      transaction_time: o.filled_at || o.submitted_at,
      symbol: o.symbol,
      qty: o.filled_qty || o.qty,
      price: o.filled_avg_price,
      side: o.side,
      order_id: o.id,
      paper_only: true
    }));
    const wanted = String(args.activity_type || '').toUpperCase();
    return { activities: wanted ? activities.filter(a => a.activity_type === wanted) : activities.reverse() };
  }

  if (name === 'get_all_positions') {
    return { positions: account.positions || [] };
  }

  if (name === 'get_open_position') {
    const symbol = String(args.symbol || '').trim().toUpperCase();
    assertSymbolInUniverse(userId, symbol);
    const position = (account.positions || []).find(p => p.symbol === symbol);
    if (!position) throw new Error('position not found');
    return { position };
  }

  if (name === 'get_orders') {
    const status = args.status || 'all';
    const limit = Math.max(1, Math.min(Number(args.limit || 50), 200));
    let orders = account.orders || [];
    if (status === 'open') orders = orders.filter(o => ['new', 'accepted', 'open'].includes(o.status));
    else if (status === 'closed') orders = orders.filter(o => ['filled', 'canceled', 'rejected'].includes(o.status));
    else if (status !== 'all') orders = orders.filter(o => o.status === status);
    return { orders: orders.slice(-limit).reverse() };
  }

  if (name === 'get_order_by_id' || name === 'get_order_by_client_id') {
    const orderId = args.order_id || args.client_order_id;
    const order = (account.orders || []).find(o => o.id === orderId || o.client_order_id === orderId);
    if (!order) throw new Error('order not found');
    return { order };
  }

  if (name === 'place_stock_order' || name === 'place_crypto_order' || name === 'place_option_order') {
    const symbol = String(args.symbol || '').trim().toUpperCase();
    const underlying = String(args.underlying_symbol || args.underlying || symbol).trim().toUpperCase();
    const side = String(args.side || '').toLowerCase();
    const qty = Number(args.qty);
    const orderType = args.type || 'market';
    const limitPrice = args.limit_price === undefined ? undefined : Number(args.limit_price);
    const fallbackPrice = Number(args.simulated_price || limitPrice || 100);
    const assetClass = name === 'place_crypto_order' ? 'crypto' : name === 'place_option_order' ? 'option' : 'us_equity';
    if (!symbol) throw new Error('symbol is required');
    assertSymbolInUniverse(userId, underlying || symbol);
    if (!['buy', 'sell'].includes(side)) throw new Error('side must be buy or sell');
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('qty must be a positive number');
    if (orderType === 'limit' && (!Number.isFinite(limitPrice) || limitPrice <= 0)) throw new Error('limit_price is required for limit orders');

    const now = new Date().toISOString();
    const simulatorClock = getNewYorkMarketClock();
    let liquidity = null;
    let liquidityError = null;
    if (assetClass === 'crypto' || !simulatorClock.weekend_closed) {
      try {
        liquidity = await fetchSimulatorLiquidity({ token, symbol, assetClass, args });
      } catch (err) {
        liquidityError = err.message || String(err);
      }
    }
    const fillDecision = assetClass !== 'crypto' && simulatorClock.weekend_closed
      ? {
          fill: false,
          status: 'accepted',
          clock: simulatorClock,
          price: null,
          reason: 'weekend_closed',
          quote: null
        }
      : liquidityError
      ? {
          fill: false,
          status: 'accepted',
          clock: simulatorClock,
          price: null,
          reason: 'liquidity_unavailable',
          quote: null,
          liquidity_error: liquidityError
        }
      : decideSimulatorFill({
          assetClass,
          orderType,
          side,
          limitPrice,
          simulatedPrice: fallbackPrice,
          liquidity,
        });
    const fillPrice = Number(fillDecision.price || fallbackPrice);
    const order = {
      id: crypto.randomUUID(),
      client_order_id: args.client_order_id || crypto.randomUUID(),
      symbol,
      asset_class: assetClass,
      side,
      qty,
      type: orderType,
      time_in_force: args.time_in_force || 'day',
      limit_price: limitPrice,
      extended_hours: Boolean(args.extended_hours),
      status: fillDecision.status,
      submitted_at: now,
      filled_at: fillDecision.fill ? now : null,
      filled_qty: fillDecision.fill ? qty : 0,
      filled_avg_price: fillDecision.fill ? fillPrice : null,
      notional: qty * fillPrice,
      simulator_clock: fillDecision.clock,
      simulator_liquidity: {
        quote: fillDecision.quote || null,
        raw_status: liquidity?.raw_status || null,
        error: fillDecision.liquidity_error || null
      },
      simulator_fill_reason: fillDecision.reason,
      simulator_note: fillDecision.fill
        ? 'Simulator fill applied because executable quote/liquidity rules allowed it.'
        : 'Simulator accepted the order but did not fill it because no executable quote was available, it is weekend-closed, or the order is not marketable.',
      paper_only: true
    };

    if (fillDecision.fill) {
      updatePaperPosition(account, symbol, side, qty, fillPrice);
    }
    account.orders = account.orders || [];
    account.orders.push(order);
    writePaperAccount(account);
    return { order, account: (await callAlpacaPaperTool(user, 'get_account_info', {}, token)).account };
  }

  if (name === 'replace_order_by_id') {
    const order = (account.orders || []).find(o => o.id === args.order_id);
    if (!order) throw new Error('order not found');
    if (order.status === 'filled') throw new Error('filled simulator orders cannot be replaced');
    Object.assign(order, args, { replaced_at: new Date().toISOString() });
    writePaperAccount(account);
    return { order };
  }

  if (name === 'cancel_order_by_id') {
    const order = (account.orders || []).find(o => o.id === args.order_id || o.client_order_id === args.order_id);
    if (!order) throw new Error('order not found');
    if (!['filled', 'canceled', 'rejected'].includes(order.status)) {
      order.status = 'canceled';
      order.canceled_at = new Date().toISOString();
      writePaperAccount(account);
    }
    return { order };
  }

  if (name === 'cancel_all_orders') {
    let canceled = 0;
    for (const order of account.orders || []) {
      if (!['filled', 'canceled', 'rejected'].includes(order.status)) {
        order.status = 'canceled';
        order.canceled_at = new Date().toISOString();
        canceled += 1;
      }
    }
    writePaperAccount(account);
    return { canceled };
  }

  if (name === 'close_position') {
    const symbol = String(args.symbol || '').trim().toUpperCase();
    assertSymbolInUniverse(userId, symbol);
    const position = (account.positions || []).find(p => p.symbol === symbol);
    if (!position) throw new Error('position not found');
    const side = Number(position.qty) > 0 ? 'sell' : 'buy';
    const qty = Math.abs(Number(position.qty));
    const price = Number(args.simulated_price || position.market_price || position.avg_entry_price || 100);
    updatePaperPosition(account, symbol, side, qty, price);
    writePaperAccount(account);
    return { closed: true, symbol, qty, simulated_price: price };
  }

  if (name === 'close_all_positions') {
    const positions = [...(account.positions || [])];
    for (const p of positions) {
      const side = Number(p.qty) > 0 ? 'sell' : 'buy';
      updatePaperPosition(account, p.symbol, side, Math.abs(Number(p.qty)), Number(p.market_price || p.avg_entry_price || 100));
    }
    writePaperAccount(account);
    return { closed: positions.length, positions };
  }

  if (name === 'exercise_options_position' || name === 'do_not_exercise_options_position') {
    return { accepted: true, instruction: name, paper_only: true, note: 'Recorded as simulator instruction only.' };
  }

  if (name === 'reset_paper_account') {
    if (args.confirm !== true) throw new Error('confirm must be true');
    const fresh = defaultPaperAccount(userId);
    writeJSON(paperAccountPath(userId), fresh);
    return { reset: true, account: fresh };
  }

  return callAlpacaDataTool(user, name, args, token);
}

async function callAlpacaDataTool(user, name, args = {}, token = '') {
  const userId = user.user_id || user.username || 'unknown';
  assertMcpUniverseForArgs(userId, args);
  const REST = 'https://api.leandata.uk';
  const RT = 'https://rt-api.leandata.uk';

  const routes = {
    get_stock_bars: [`${REST}/v1/history/bars`, args],
    get_stock_quotes: [`${REST}/v1/stock/history/trade_quote`, { ...args, data_type: 'quotes' }],
    get_stock_trades: [`${REST}/v1/stock/history/trade_quote`, { ...args, data_type: 'trades' }],
    get_stock_snapshot: [`${RT}/v1/stocks/snapshot`, args],
    get_stock_latest_bar: [`${RT}/v1/stocks/latest/bar`, args],
    get_stock_latest_quote: [`${RT}/v1/stocks/latest/quote`, args],
    get_stock_latest_trade: [`${RT}/v1/stocks/latest/trade`, args],
    get_crypto_latest_orderbook: [`${REST}/v1/crypto/us/latest/orderbooks`, args],
    get_option_contracts: [`${REST}/v1/options/contracts`, args],
    get_option_chain: [`${REST}/v1/options/snapshots/expiry`, args],
    get_option_snapshot: [`${REST}/v1/options/snapshots`, args],
    get_option_bars: [`${REST}/v1/history/options/bars`, args],
    get_option_trades: [`${REST}/v1/history/options/trades`, args],
    get_option_latest_trade: [`${REST}/v1/options/snapshots/trade`, args],
    get_option_latest_quote: [`${REST}/v1/options/snapshots/quote`, args],
    get_news: [`${REST}/v1/history/news`, args],
    get_corporate_actions: [`${REST}/v1/corporate/actions`, args],
    get_corporate_action_announcements: [`${REST}/v1/corporate/actions`, args],
    get_calendar: [`${REST}/v1/market/calendar`, args],
    get_clock: [`${RT}/v1/market/clock`, args],
    get_most_active_stocks: [`${RT}/v1/stocks/most-active`, args],
    get_market_movers: [`${RT}/v1/stocks/movers`, args],
  };

  if (name === 'get_all_assets') {
    return { assets: [], note: 'Asset directory is not fully materialized yet; add symbols to watchlist before using data/trading tools.' };
  }

  if (name === 'get_asset') {
    const symbol = String(args.symbol || '').toUpperCase();
    assertSymbolInUniverse(userId, symbol);
    return { asset: { symbol, tradable: true, status: 'active', asset_class: 'us_equity', exchange: args.exchange || 'US', source: 'leandata-watchlist' } };
  }

  if (name === 'get_option_contract') {
    return postLeandataJson(token, `${REST}/v1/options/contracts`, args);
  }

  if (name === 'get_option_exchange_codes') {
    return {
      exchanges: {
        A: 'NYSE American Options',
        B: 'BOX Options',
        C: 'Cboe Options',
        I: 'Nasdaq ISE',
        P: 'NYSE Arca Options',
        Q: 'Nasdaq Options',
        W: 'Cboe C2 Options',
        X: 'Nasdaq PHLX',
      },
      source: 'static-reference'
    };
  }

  if (['get_fixed_income_latest_quotes', 'get_index_latest_values', 'get_index_values'].includes(name)) {
    return { unavailable: true, tool: name, message: 'Tool is exposed for Alpaca compatibility; Leandata backend route is not enabled yet.' };
  }

  if (['get_locates', 'create_locate', 'get_locate', 'get_locate_quotes'].includes(name)) {
    return { simulated: true, tool: name, locates: [], message: 'Locate tools are simulator-only and do not contact a broker.' };
  }

  if (['get_corporate_action_announcement'].includes(name)) {
    return { unavailable: true, tool: name, message: 'Single announcement lookup route is not enabled yet.' };
  }

  const route = routes[name];
  if (route) {
    const [url, payload] = route;
    return postLeandataJson(token, url, payload);
  }

  throw new Error(`Unknown tool: ${name}`);
}

async function handleMcpRequest(principal, message) {
  const id = Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : undefined;
  if (!message || message.jsonrpc !== '2.0') {
    return mcpJsonRpcError(id, -32600, 'Invalid JSON-RPC request');
  }

  if (message.method === 'initialize') {
    const requestedVersion = message.params?.protocolVersion || '2025-06-18';
    return mcpJsonRpc(id, {
      protocolVersion: requestedVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'leandata-alpaca-paper', version: '0.1.0' }
    });
  }

  if (message.method === 'notifications/initialized') {
    return undefined;
  }

  if (message.method === 'tools/list') {
    return mcpJsonRpc(id, { tools: ALL_MCP_TOOLS });
  }

  if (message.method === 'tools/call') {
    const name = message.params?.name;
    const args = message.params?.arguments || {};
    const userId = principal.user.user_id || principal.user.username || 'unknown';
    const started = Date.now();
    try {
      const payload = await callAlpacaPaperTool(principal.user, name, args, principal.token);
      appendMcpAudit(userId, {
        tool: name,
        arguments: cleanMcpArgs(args),
        ok: true,
        duration_ms: Date.now() - started,
        result_summary: summarizeMcpResult(payload)
      });
      return mcpJsonRpc(id, mcpTextResult(payload));
    } catch (err) {
      appendMcpAudit(userId, {
        tool: name,
        arguments: cleanMcpArgs(args),
        ok: false,
        duration_ms: Date.now() - started,
        error: err.message || 'Tool call failed'
      });
      return mcpJsonRpcError(id, -32000, err.message || 'Tool call failed');
    }
  }

  if (message.method === 'ping') {
    return mcpJsonRpc(id, {});
  }

  if (id === undefined) return undefined;
  return mcpJsonRpcError(id, -32601, `Method not found: ${message.method}`);
}

const MCP_MAX_BATCH_SIZE = Math.max(1, Math.min(Number(process.env.MCP_MAX_BATCH_SIZE) || 20, 100));
const MCP_BATCH_CONCURRENCY = Math.max(1, Math.min(Number(process.env.MCP_BATCH_CONCURRENCY) || 4, MCP_MAX_BATCH_SIZE));

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

app.get('/mcp/alpaca', asyncRoute(async (req, res) => {
  const principal = (await resolveMcpPrincipal(req));
  if (!principal) return res.status(401).json({ error: 'Missing or invalid Leandata bearer token.' });
  if (principal.expired) return res.status(403).json({ error: 'Leandata token expired.' });
  return res.json({
    name: 'leandata-alpaca-paper',
    transport: 'streamable-http',
    endpoint: '/mcp/alpaca',
    paper_only: true,
    user_id: principal.user.user_id,
    tools: ALPACA_PAPER_TOOLS.map(t => t.name)
  });
}));

app.post('/mcp/alpaca', asyncRoute(async (req, res) => {
  const principal = (await resolveMcpPrincipal(req));
  if (!principal) return res.status(401).json({ error: 'Missing or invalid Leandata bearer token.' });
  if (principal.expired) return res.status(403).json({ error: 'Leandata token expired.' });

  const messages = Array.isArray(req.body) ? req.body : [req.body];
  if (messages.length > MCP_MAX_BATCH_SIZE) {
    return res.status(400).json({ error: `MCP batch limit is ${MCP_MAX_BATCH_SIZE} requests.` });
  }
  const replies = (await mapWithConcurrency(messages, MCP_BATCH_CONCURRENCY, msg => handleMcpRequest(principal, msg))).filter(Boolean);
  if (replies.length === 0) return res.status(202).end();
  res.setHeader('Mcp-Session-Id', safePaperUserId(principal.user.user_id || 'unknown'));
  return res.json(Array.isArray(req.body) ? replies : replies[0]);
}));

// ============================================================
// PAYMENT: Server-authoritative bundles and local mock provider
// ============================================================
app.use('/api/payment', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
});

app.get('/api/payment/checkout-info', asyncRoute(async (req, res) => {
  const context = (await resolvePaymentCheckoutContext(req, req.query.checkout_token));
  if (!context) {
    return res.status(401).json({
      success: false,
      message: '结账凭证已失效，请从注册页或账户管理页重新进入。'
    });
  }
  const suggestedMode = context.suggested_tier === 'value'
    ? (context.suggested_mode || 'stocks')
    : null;
  const suggestedBundleId = [
    context.suggested_tier,
    suggestedMode,
    '1m'
  ].filter(Boolean).join('-');
  const fxSnapshot = await getUsdToCadRate();
  return res.json({
    success: true,
    kind: context.kind,
    identity: context.kind === 'registration'
      ? {
          user_id: context.registration.username,
          email: context.registration.email
        }
      : {
          user_id: context.localUser.username || context.user_id,
          current_tier: context.localUser.tier || context.proxyUser.role || 'standard',
          current_expiry: context.proxyUser.expires_at || null
        },
    plans: checkoutPlansForContext(context),
    bundles: Object.values(PAYMENT_BUNDLES)
      .filter(bundle => paymentBundleAllowedForContext(bundle, context))
      .map(bundle => publicPaymentBundle(bundle, fxSnapshot)),
    payment_methods: enabledPaymentMethods(),
    suggested_bundle_id: PAYMENT_BUNDLES[suggestedBundleId]
      && paymentBundleAllowedForContext(PAYMENT_BUNDLES[suggestedBundleId], context)
      ? suggestedBundleId
      : (context.kind === 'registration' ? 'standard-1m' : 'standard-1m'),
    mock_enabled: process.env.PAYMENT_MOCK_ENABLED === 'true',
    pricing_notice: '卡支付以美元锚定计价：USD 按美元锚定价直接结算，CAD 按实时 USD→CAD 汇率折算；人民币套餐价独立计价，不受汇率影响。结账前会显示最终币种和金额。'
  });
}));

// Current USD->CAD rate used for CAD card pricing (USD-anchored). CNY pricing
// is independent and never derived from this rate.
app.get('/api/payment/fx', asyncRoute(async (req, res) => {
  const fx = await getUsdToCadRate();
  res.setHeader('Cache-Control', 'no-store');
  return res.json({
    success: true,
    usd_cad: { rate: fx.rate, as_of: fx.asOf || fx.as_of, source: fx.source, live: Boolean(fx.live) },
    anchor: 'USD',
    anchor_monthly_usd_minor: { ...STRIPE_MONTHLY_PRICES_USD_MINOR }
  });
}));

app.post('/api/payment/orders', asyncRoute(async (req, res) => {
  const context = (await resolvePaymentCheckoutContext(req, req.body?.checkout_token));
  if (!context) {
    return res.status(401).json({
      success: false,
      message: '结账凭证已失效，请重新进入结账页。'
    });
  }
  const bundleId = String(req.body?.bundle_id || '').trim();
  const paymentMethod = String(req.body?.payment_method || '').trim();
  if(bundleId==='trial' || bundleId.startsWith('trial-')) return res.status(410).json({success:false,error:'product_retired',message:'Trial 已停售。'});
  const bundle = PAYMENT_BUNDLES[bundleId];
  if (!bundle || !paymentBundleAllowedForContext(bundle, context)) {
    return res.status(400).json({ success: false, message: '请选择有效的支付套餐。' });
  }
  if (!PAYMENT_METHOD_IDS.has(paymentMethod)) {
    return res.status(400).json({ success: false, message: '请选择有效的支付方式。' });
  }
  const paymentMethodConfig = enabledPaymentMethods().find(method => method.id === paymentMethod);
  if (!paymentMethodConfig) {
    return res.status(400).json({ success: false, message: '该支付方式尚未启用。' });
  }
  if (!paymentMethodConfig.available) {
    return res.status(503).json({
      success: false,
      message: paymentMethod === 'alipay'
        ? '支付宝暂时不可用，请稍后重试。'
        : '该支付方式暂时不可用。'
    });
  }
  const providerCharge = paymentMethod === 'stripe_card'
    ? await stripeProviderCharge(bundle, req.body?.stripe_currency)
    : paymentMethod === 'alipay'
      ? zpayProviderCharge(bundle)
      : null;
  if (paymentMethod === 'stripe_card' && !providerCharge) {
    return res.status(400).json({
      success: false,
      message: 'Stripe 仅支持 CAD 或 USD 结账。'
    });
  }

  if (context.kind === 'registration') {
    const approved = (await findLocalAccount(accountRegistryId(context.registration)));
    if (approved) {
      return res.status(409).json({
        success: false,
        message: '该用户名已经开通，请使用账户管理续费。'
      });
    }
  }

  const resumeToken = crypto.randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  let order = {
    id: `pay_${crypto.randomUUID()}`,
    kind: context.kind,
    registration_id: context.kind === 'registration' ? context.registration.id : null,
    registration: context.kind === 'registration'
      ? {
          username: context.registration.username,
          phone: context.registration.phone,
          email: context.registration.email
        }
      : null,
    user_id: context.kind === 'renewal' ? context.user_id : null,
    bundle_id: bundle.id,
    bundle: publicPaymentBundle(bundle, await getUsdToCadRate()),
    payment_method: paymentMethod,
    checkout_locale: req.body?.checkout_locale === 'en' ? 'en' : 'zh',
    ...(providerCharge && { provider_charge: providerCharge }),
    provider: process.env.PAYMENT_MOCK_ENABLED === 'true'
      ? 'local_mock'
      : paymentMethod === 'stripe_card'
        ? 'stripe_checkout'
        : paymentMethod === 'alipay'
          ? 'zpay'
          : 'easypay',
    status: 'PENDING',
    payment_status: 'UNPAID',
    resume_token_hash: paymentTokenHash(resumeToken),
    ...(context.kind === 'registration' && {
      checkout_token_hash: context.registration.checkout_token_hash
    }),
    created_at: now,
    fulfillment_attempts: 0
  };
  await commerceStore.create(order);

  let checkoutUrl = null;
  if (paymentMethod === 'alipay' && process.env.PAYMENT_MOCK_ENABLED !== 'true') {
    if (!zpayConfigured()) {
      await updatePaymentOrder(order.id, current => ({
        ...current,
        status: 'FAILED',
        last_error: 'Z-Pay 尚未配置。'
      }));
      return res.status(503).json({
        success: false,
        message: '支付宝商户信息尚未配置。'
      });
    }
    try {
      checkoutUrl = createZpayCheckoutUrl(
        req,
        order,
        bundle,
        context.kind === 'registration' ? String(req.body.checkout_token || '') : ''
      );
      order = await updatePaymentOrder(order.id, current => ({
        ...current,
        zpay_out_trade_no: order.id,
        zpay_subject: `Leandata ${bundle.name} ${bundle.months}M`,
        checkout_url: checkoutUrl
      }));
    } catch (error) {
      await updatePaymentOrder(order.id, current => ({
        ...current,
        status: 'FAILED',
        last_error: `Z-Pay 结账创建失败：${error.message}`
      }));
      return res.status(502).json({
        success: false,
        message: '无法创建支付宝支付，请稍后重试。'
      });
    }
  }
  if (paymentMethod === 'stripe_card' && process.env.PAYMENT_MOCK_ENABLED !== 'true') {
    if (!stripeConfigured()) {
      await updatePaymentOrder(order.id, current => ({
        ...current,
        status: 'FAILED',
        last_error: 'Stripe 尚未配置。'
      }));
      return res.status(503).json({
        success: false,
        message: 'Stripe 测试/正式密钥与 webhook secret 尚未配置。'
      });
    }

    const baseUrl = paymentBaseUrl(req);
    const returnQuery = new URLSearchParams({
      stripe_order: order.id,
      ...(context.kind === 'registration' && req.body?.checkout_token
        ? { checkout_token: String(req.body.checkout_token) }
        : {})
    });
    const successUrl = `${baseUrl}/checkout?${returnQuery.toString()}`;
    const cancelQuery = new URLSearchParams(returnQuery);
    cancelQuery.set('stripe_cancelled', '1');

    try {
      const session = await createStripeCheckoutSession(
        order,
        bundle,
        context.kind === 'registration'
          ? context.registration.email
          : (context.localUser.email || undefined),
        successUrl,
        `${baseUrl}/checkout?${cancelQuery.toString()}`
      );
      checkoutUrl = session.url;
      order = await updatePaymentOrder(order.id, current => ({
        ...current,
        stripe_checkout_session_id: session.id,
        checkout_url: session.url
      }));
    } catch (error) {
      await updatePaymentOrder(order.id, current => ({
        ...current,
        status: 'FAILED',
        last_error: `Stripe Checkout 创建失败：${error.message}`
      }));
      return res.status(502).json({
        success: false,
        message: '无法创建 Stripe Checkout，请稍后重试。'
      });
    }
  }

  return res.status(201).json({
    success: true,
    order: publicPaymentOrder(order),
    resume_token: resumeToken,
    mock_enabled: process.env.PAYMENT_MOCK_ENABLED === 'true',
    checkout_url: checkoutUrl
  });
}));

app.get('/api/payment/orders/:id', asyncRoute(async (req, res) => {
  const order = (await readPaymentOrders()).find(item => item.id === req.params.id);
  if (!order || !(await paymentOrderAccessAllowed(
    req,
    order,
    req.query.resume_token,
    req.query.checkout_token
  ))) {
    return res.status(404).json({ success: false, message: '支付订单不存在。' });
  }
  if (order.status === 'COMPLETED') await portalStore.flush();
  return res.json({
    success: true,
    order: publicPaymentOrder(order),
    ...(order.kind === 'registration'
      && order.status === 'COMPLETED'
      && order.issued_token
      ? { issued_token: order.issued_token }
      : {})
  });
}));

app.post('/api/payment/mock/:id/complete', asyncRoute(async (req, res) => {
  if (process.env.PAYMENT_MOCK_ENABLED !== 'true') {
    return res.status(404).json({ success: false, message: '本地模拟支付未启用。' });
  }
  let order = (await readPaymentOrders()).find(item => item.id === req.params.id);
  if (!order || !(await paymentOrderAccessAllowed(req, order, req.body?.resume_token))) {
    return res.status(404).json({ success: false, message: '支付订单不存在。' });
  }
  if (order.status === 'CANCELLED') {
    return res.status(409).json({ success: false, message: '订单已取消。' });
  }
  if (order.status !== 'COMPLETED' && order.payment_status !== 'PAID') {
    const paidAt = new Date().toISOString();
    order = await updatePaymentOrder(order.id, current => ({
      ...current,
      payment_status: 'PAID',
      status: 'PAID',
      paid_at: paidAt,
      provider_payment_id: `mock_${crypto.randomUUID()}`
    }));
  }

  try {
    const fulfilled = await fulfillPaymentOrder(order.id);
    return res.json({
      success: true,
      order: publicPaymentOrder(fulfilled.order),
      issued_token: fulfilled.order.kind === 'registration' ? fulfilled.token : undefined
    });
  } catch (error) {
    const failedOrder = (await readPaymentOrders()).find(item => item.id === order.id);
    return res.status(error.statusCode || 500).json({
      success: false,
      retryable: failedOrder?.payment_status === 'PAID',
      message: error.message,
      order: failedOrder ? publicPaymentOrder(failedOrder) : null
    });
  }
}));

// ============================================================
// PUBLIC: Buyer Registration
// ============================================================
app.post('/api/register/request-code', asyncRoute(async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  if (!isValidEmail(email)) {
    return res.status(400).json({ success: false, message: '请输入有效的邮箱地址。' });
  }
  if (!emailSetting('EMAIL_VERIFY_SECRET')
    || (emailSetting('EMAIL_TEST_MODE') !== 'memory' && !emailSmtpConfig())) {
    return res.status(503).json({ success: false, message: '邮箱验证服务尚未配置完成。' });
  }

  const rate = checkVerificationSendRate(req, email);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfter));
    return res.status(429).json({
      success: false,
      message: '验证码发送次数过多，请稍后再试。',
      retry_after: rate.retryAfter
    });
  }

  const now = Date.now();
  const challenges = readJSON(EMAIL_VERIFICATION_FILE, []);
  const previous = challenges.find(entry => entry.email === email && entry.status === 'pending');
  if (previous && now - new Date(previous.sent_at).getTime() < EMAIL_CODE_RESEND_COOLDOWN_MS) {
    const retryAfter = Math.max(
      1,
      Math.ceil((new Date(previous.sent_at).getTime() + EMAIL_CODE_RESEND_COOLDOWN_MS - now) / 1000)
    );
    res.setHeader('Retry-After', String(retryAfter));
    return res.status(429).json({
      success: false,
      message: '验证码已发送，请稍后再试。',
      retry_after: retryAfter
    });
  }

  const challengeId = crypto.randomUUID();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const sentAt = new Date(now).toISOString();
  const challenge = {
    id: challengeId,
    email,
    code_hash: verificationCodeHash(challengeId, code),
    attempts: 0,
    status: 'pending',
    sent_at: sentAt,
    expires_at: new Date(now + EMAIL_CODE_TTL_MS).toISOString()
  };
  const nextChallenges = challenges
    .filter(entry => !(entry.email === email && entry.status === 'pending'));
  nextChallenges.push(challenge);
  writeJSONAtomic(EMAIL_VERIFICATION_FILE, nextChallenges);

  try {
    await sendVerificationEmail(email, code);
  } catch (error) {
    writeJSONAtomic(
      EMAIL_VERIFICATION_FILE,
      nextChallenges.filter(entry => entry.id !== challengeId)
    );
    console.error('Verification email send error:', error.message);
    return res.status(502).json({ success: false, message: '验证码邮件发送失败，请稍后重试。' });
  }

  return res.status(202).json({
    success: true,
    challenge_id: challengeId,
    expires_in: Math.floor(EMAIL_CODE_TTL_MS / 1000),
    message: `验证码已发送到 ${email}。`
  });
}));

app.post('/api/register', identityRoute(async (req, res) => {
  const {
    username,
    phone,
    tier,
    email,
    verification_id: verificationId,
    verification_code: verificationCode
  } = req.body || {};
  const cleanUsername = (username || '').trim();
  const cleanPhone = (phone || '').trim();
  const cleanEmail = normalizeEmail(email);
  const identity = canonicalAccountIdentity({
    username: cleanUsername,
    phone: cleanPhone,
    email: cleanEmail
  });

  if (!cleanUsername || !cleanPhone || !cleanEmail || !verificationId || !verificationCode) {
    return res.status(400).json({ success: false, message: '邮箱、验证码、用户名和手机号都是必填的。' });
  }
  if (!isValidEmail(cleanEmail)) {
    return res.status(400).json({ success: false, message: '邮箱格式不正确。' });
  }
  if (!/^\d{6}$/.test(String(verificationCode).trim())) {
    return res.status(400).json({ success: false, message: '验证码必须是 6 位数字。' });
  }
  if (!hasCompleteAccountIdentity(identity)) {
    return res.status(400).json({ success: false, message: '用户名和手机号必须共同构成账户标识。' });
  }

  const requestedTier = String(tier || 'free').trim().toLowerCase();
  if (requestedTier==='trial') return res.status(410).json({success:false,error:'product_retired',message:'Trial 已停售，请注册 Free 后选择现售套餐。'});
  if (requestedTier !== 'free') {
    return res.status(400).json({
      success: false,
      error: 'registration_is_free_only',
      message: '注册默认开通 Free。付费套餐请先注册并从账户管理中心升级。'
    });
  }
  const selectedTier = 'free';

  if (!emailSetting('EMAIL_VERIFY_SECRET')) {
    return res.status(503).json({ success: false, message: '邮箱验证服务尚未配置完成。' });
  }
  const challenges = readJSON(EMAIL_VERIFICATION_FILE, []);
  const challenge = challenges.find(entry => (
    entry.id === String(verificationId).trim() && entry.email === cleanEmail
  ));
  if (!challenge || challenge.status !== 'pending') {
    return res.status(400).json({ success: false, message: '验证码无效或已使用，请重新获取验证码。' });
  }
  if (new Date(challenge.expires_at).getTime() <= Date.now()) {
    challenge.status = 'expired';
    writeJSONAtomic(EMAIL_VERIFICATION_FILE, challenges);
    return res.status(400).json({ success: false, message: '验证码已过期，请重新获取验证码。' });
  }
  challenge.attempts = Number(challenge.attempts || 0) + 1;
  const matches = safeEqual(
    challenge.code_hash,
    verificationCodeHash(challenge.id, String(verificationCode).trim())
  );
  if (!matches) {
    if (challenge.attempts >= EMAIL_CODE_MAX_ATTEMPTS) challenge.status = 'locked';
    writeJSONAtomic(EMAIL_VERIFICATION_FILE, challenges);
    return res.status(400).json({
      success: false,
      message: challenge.status === 'locked'
        ? '验证码错误次数过多，请重新获取验证码。'
        : '验证码错误，请重试。'
    });
  }
  challenge.status = 'used';
  challenge.verified_at = new Date().toISOString();
  writeJSONAtomic(EMAIL_VERIFICATION_FILE, challenges);

  const users = (await readPortalJSON(USERS_FILE));
  const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
  const proxyUsers = Array.isArray(proxyData.users) ? proxyData.users : [];
  const existingUser = users.find(user => sameAccountIdentity(user, identity));
  if (existingUser) {
    const storedEmail = existingUser.email ? normalizeEmail(existingUser.email) : null;
    if (!storedEmail || storedEmail !== cleanEmail) {
      return res.status(409).json({
        success: false,
        message: '账户信息已被使用或无效，请直接登录。'
      });
    }

    const proxyUser = proxyUsers.find(user => user.user_id === accountRegistryId(existingUser));
    if (proxyUser?.token) {
      const tierId = existingUser.tier || proxyUser.role || 'free';
      return res.json({
        success: true,
        status: 'existing_account',
        message: '该用户名和手机号的组合已开通。请前往账户管理升级或查看用量。',
        account_url: '/account',
        tier: tierId,
        current_plan: publicPlan(tierId)
      });
    }
    return res.json({
      success: true,
      status: 'sync_pending',
      message: '该账户组合正在同步到数据服务；请稍后从账户管理登录。'
    });
  }

  const accountId = accountRegistryIdForNewIdentity(identity, cleanUsername, users, proxyUsers);
  const entry = {
    id: crypto.randomUUID(),
    type: 'registration',
    username: cleanUsername,
    phone: cleanPhone,
    tier: selectedTier,
    email: cleanEmail,
    email_verified: true,
    email_verified_at: challenge.verified_at,
    account_id: accountId,
    registered_at: new Date().toISOString()
  };
  try {
    const provisioned = await provisionFreeRegistration(entry);
    return res.status(201).json({
      success: true,
      status: 'approved',
      message: 'Free 计划已启用。请立即复制并安全保存你的 Token。',
      token: provisioned.token,
      expiry: provisioned.expiresAt,
      role: provisioned.role,
      tier: 'free',
      current_plan: publicPlan('free')
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || '无法启用 Free 计划。'
    });
  }
}));

// ============================================================
// PUBLIC: One-off bulk download estimates and order requests
// ============================================================
const BULK_SCHEMA_IDS = new Set([
  'options_eod_theta',
  'options_eod_alpaca',
  'options_oi',
  'options_contracts',
  'stock_minute',
  'stock_daily'
]);
const BULK_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function normalizeBulkRequest(body = {}) {
  const tickers = [...new Set(
    (Array.isArray(body.tickers) ? body.tickers : String(body.tickers || '').split(/[\s,]+/))
      .map(value => String(value).trim().toUpperCase())
      .filter(Boolean)
  )];
  const schemasInput = body.schemas ?? body.datasets;
  const schemas = [...new Set(
    (Array.isArray(schemasInput) ? schemasInput : String(schemasInput || '').split(','))
      .map(value => String(value).trim().toLowerCase())
      .filter(Boolean)
  )];
  return {
    tickers,
    schemas,
    start: String(body.start || '2021-01-01').trim(),
    end: String(body.end || '2026-07-22').trim(),
    custom_request: String(body.custom_request || '').trim()
  };
}

function validateBulkRequest({ tickers, schemas, start, end, custom_request: customRequest }) {
  if (schemas.length > 0 && tickers.length === 0) {
    return 'At least one ticker is required for measured datasets.';
  }
  if (tickers.length > 1000) return 'A single order supports at most 1,000 tickers.';
  if (tickers.some(ticker => !/^(?:\^[A-Z0-9]+|[A-Z0-9][A-Z0-9./-]{0,31})$/.test(ticker) || ticker.includes('..'))) {
    return 'One or more tickers are invalid.';
  }
  if (schemas.length === 0 && !customRequest) {
    return 'Select at least one bulk dataset or describe a custom endpoint request.';
  }
  if (schemas.some(schema => !BULK_SCHEMA_IDS.has(schema))) {
    return 'One or more bulk datasets are not available for measured estimates.';
  }
  if (customRequest.length > 2000) {
    return 'Custom endpoint requests must be 2,000 characters or fewer.';
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return 'Start and end must use YYYY-MM-DD.';
  }
  const startDate = new Date(`${start}T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return 'Start or end date is invalid.';
  }
  if (startDate > endDate) return 'Start must be on or before end.';
  return null;
}

async function fetchBulkEstimate(payload) {
  const response = await fetch(`${PROXY_REST_URL}/v1/bulk/estimate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      tickers: payload.tickers,
      schemas: payload.schemas
    })
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || data.error || 'Bulk estimate failed.');
    error.status = response.status;
    throw error;
  }
  return data;
}

app.post('/api/bulk/estimate', asyncRoute(async (req, res) => {
  const payload = normalizeBulkRequest(req.body);
  const validationError = validateBulkRequest(payload);
  if (validationError) {
    return res.status(400).json({
      success: false,
      error: 'invalid_bulk_request',
      message: validationError
    });
  }
  if (payload.schemas.length === 0) {
    return res.status(422).json({
      success: false,
      error: 'manual_quote_required',
      message: 'Custom endpoint requests require a manual quote. Submit the request with your contact details.'
    });
  }
  try {
    const estimate = await fetchBulkEstimate(payload);
    return res.json({
      success: true,
      ...estimate,
      requested_range: { start: payload.start, end: payload.end },
      range_pricing_note: 'The current estimate uses the measured full archive window. Final billing uses the fulfilled slice measured in uncompressed bytes.'
    });
  } catch (error) {
    console.error('Bulk estimate proxy error:', error.message);
    return res.status(error.status || 502).json({
      success: false,
      error: 'bulk_estimate_unavailable',
      message: error.message
    });
  }
}));

app.post('/api/bulk/orders', asyncRoute(async (req, res) => {
  const payload = normalizeBulkRequest(req.body);
  const validationError = validateBulkRequest(payload);
  if (validationError) {
    return res.status(400).json({
      success: false,
      error: 'invalid_bulk_request',
      message: validationError
    });
  }

  const username = String(req.body?.username || '').trim();
  const phone = String(req.body?.phone || '').trim();
  const email = String(req.body?.email || '').trim();
  if (!username || !phone || !email) {
    return res.status(400).json({
      success: false,
      error: 'contact_required',
      message: 'Username, phone, and email are required.'
    });
  }
  if (!BULK_EMAIL_RE.test(email)) {
    return res.status(400).json({
      success: false,
      error: 'invalid_email',
      message: 'A valid email address is required.'
    });
  }

  try {
    const estimate = payload.schemas.length > 0
      ? await fetchBulkEstimate(payload)
      : null;
    const order = await portalStore.mutate(async () => {
    const orders = (await readPortalJSON(BULK_ORDERS_FILE, []));
    const quoteMode = payload.custom_request
      ? (payload.schemas.length > 0 ? 'mixed' : 'manual')
      : 'measured';
    const order = {
      id: crypto.randomUUID(),
      status: 'pending',
      quote_mode: quoteMode,
      username,
      phone,
      email,
      tickers: payload.tickers,
      schemas: payload.schemas,
      start: payload.start,
      end: payload.end,
      estimate,
      custom_request: payload.custom_request.slice(0, 2000),
      note: String(req.body?.note || '').trim().slice(0, 1000),
      created_at: new Date().toISOString()
    };
    orders.push(order);
    (await writePortalJSON(BULK_ORDERS_FILE, orders));
    return order;
    });
    return res.status(201).json({
      success: true,
      order_id: order.id,
      status: order.status,
      quote_mode: order.quote_mode,
      manual_quote_required: Boolean(payload.custom_request),
      estimated_raw_bytes: estimate?.estimated_raw_bytes ?? null,
      estimated_transfer_bytes: estimate?.estimated_transfer_bytes ?? null,
      estimated_price: estimate?.pricing?.estimated_price ?? null,
      currency: estimate?.pricing?.currency || 'CNY'
    });
  } catch (error) {
    console.error('Bulk order estimate error:', error.message);
    return res.status(error.status || 502).json({
      success: false,
      error: 'bulk_order_unavailable',
      message: error.message
    });
  }
}));

app.get('/api/admin/bulk-orders', requireAdmin, asyncRoute(async (_req, res) => {
  const orders = (await readPortalJSON(BULK_ORDERS_FILE, []))
    .sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')));
  return res.json({ success: true, orders });
}));

app.post('/api/admin/bulk-orders/:id/status', requireAdmin, identityRoute(async (req, res) => {
  const allowed = new Set(['pending', 'approved', 'rejected', 'fulfilled']);
  const status = String(req.body?.status || '').trim().toLowerCase();
  if (!allowed.has(status)) {
    return res.status(400).json({ success: false, message: 'Invalid bulk order status.' });
  }

  const orders = (await readPortalJSON(BULK_ORDERS_FILE, []));
  const order = orders.find(item => item.id === req.params.id);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Bulk order not found.' });
  }

  order.status = status;
  order.updated_at = new Date().toISOString();
  const actualRawBytes = Number(req.body?.actual_raw_bytes);
  if (Number.isSafeInteger(actualRawBytes) && actualRawBytes >= 0) {
    const billableGb = Math.max(50, Math.ceil(actualRawBytes / 1_000_000_000));
    order.actual_raw_bytes = actualRawBytes;
    order.final_price = 50 + Math.max(0, billableGb - 50);
    order.currency = 'CNY';
  }
  const quotedPrice = Number(req.body?.quoted_price);
  if (Number.isFinite(quotedPrice) && quotedPrice >= 0 && quotedPrice <= 1_000_000_000) {
    order.quoted_price = Math.round(quotedPrice * 100) / 100;
    order.currency = 'CNY';
    if (status === 'fulfilled' && order.final_price === undefined) {
      order.final_price = order.quoted_price;
    }
  }
  order.admin_note = String(req.body?.admin_note || '').trim().slice(0, 1000);
  (await writePortalJSON(BULK_ORDERS_FILE, orders));
  return res.json({
    success: true,
    order_id: order.id,
    status: order.status,
    quoted_price: order.quoted_price ?? null,
    final_price: order.final_price ?? null,
    currency: order.currency || order.estimate?.pricing?.currency || 'CNY'
  });
}));

// ============================================================
// ACCOUNT: Login, overview, logout, and renewal request
// ============================================================
app.use('/api/account', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
});

app.post('/api/account/login-code', asyncRoute(async (req, res) => {
  const credential = req.body?.credential || req.body || {};
  const username = String(credential.user_id || credential.username || '').trim();
  const phone = String(credential.phone || '').trim();
  const email = String(credential.email || '').trim();

  if ((!phone && !isValidEmail(email)) || (email && !isValidEmail(email)) || email.length > 254 || username.length > 128 || phone.length > 64) {
    return res.status(400).json({ success: false, message: '请提供邮箱或手机号。' });
  }

  // 1. IP rate limit check FIRST — invalid requests hit the IP send limiter too
  const ipRate = checkAccountLoginCodeIpRate(req);
  if (!ipRate.allowed) {
    res.setHeader('Retry-After', String(ipRate.retryAfter));
    return res.status(429).json({
      success: false,
      message: '验证码发送过于频繁，请稍后重试。',
      retry_after: ipRate.retryAfter
    });
  }

  recordAccountLoginCodeIpSent(req);

  const localMatches = await findAccountLoginMatches(credential);
  const localUser = localMatches.length === 1 ? localMatches[0] : null;
  const accountId = localUser ? accountRegistryId(localUser) : '';
  const proxyUser = accountId ? (await findProxyAccount(accountId)) : null;
  const targetEmail = localUser?.email || proxyUser?.email || null;

  // Unknown account or missing/invalid email: return the exact same success shape/message as valid target
  if (!localUser || !targetEmail || !isValidEmail(targetEmail)) {
    return res.status(202).json({
      success: true,
      challenge_id: crypto.randomUUID(),
      expires_in: Math.floor(ACCOUNT_LOGIN_CODE_TTL_MS / 1000),
      message: '验证码已发送到绑定邮箱。'
    });
  }

  // 2. Per-account rate limiting and cooldown
  const accountRate = checkAccountLoginCodeAccountRate(req, accountId);
  if (!accountRate.allowed) {
    res.setHeader('Retry-After', String(accountRate.retryAfter));
    return res.status(429).json({
      success: false,
      message: '验证码发送过于频繁，请稍后重试。',
      retry_after: accountRate.retryAfter
    });
  }

  cleanLoginChallenges();
  if (accountLoginChallenges.size >= 1000) {
    const oldestKey = accountLoginChallenges.keys().next().value;
    if (oldestKey) accountLoginChallenges.delete(oldestKey);
  }

  const challengeId = crypto.randomUUID();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const now = Date.now();
  const challenge = {
    id: challengeId,
    account_id: accountId,
    purpose: 'account_login',
    email: targetEmail,
    code_hash: loginChallengeCodeHash(challengeId, 'account_login', accountId, code),
    attempts: 0,
    max_attempts: ACCOUNT_LOGIN_CODE_MAX_ATTEMPTS,
    created_at: now,
    expires_at: now + ACCOUNT_LOGIN_CODE_TTL_MS,
    consumed: false
  };

  accountLoginChallenges.set(challengeId, challenge);
  recordAccountLoginCodeAccountSent(req, accountId);

  try {
    await sendAccountLoginEmail(targetEmail, code, localUser.username || username);
  } catch (err) {
    accountLoginChallenges.delete(challengeId);
    console.error('Account login email send error:', err.message);
    return res.status(502).json({ success: false, message: '验证码邮件发送失败，请稍后重试。' });
  }

  return res.status(202).json({
    success: true,
    challenge_id: challengeId,
    expires_in: Math.floor(ACCOUNT_LOGIN_CODE_TTL_MS / 1000),
    message: '验证码已发送到绑定邮箱。'
  });
}));

app.post('/api/account/login', identityRoute(async (req, res) => {
  const credential = req.body?.credential;
  const username = String(credential?.user_id || credential?.username || '').trim();
  const phone = String(credential?.phone || '').trim();
  const email = String(credential?.email || '').trim();
  const tokenSecret = String(credential?.token || '').trim();
  const challengeId = String(credential?.challenge_id || credential?.verification_id || '').trim();
  const otpCode = String(credential?.code || credential?.verification_code || credential?.login_code || '').trim();

  if ((!phone && !isValidEmail(email)) || (email && !isValidEmail(email)) || email.length > 254 || username.length > 128 || phone.length > 64) {
    return res.status(400).json({ success: false, message: '请提供邮箱或手机号。' });
  }

  if (!tokenSecret && !otpCode) {
    return res.status(400).json({
      success: false,
      message: '请提供 API Token 或邮箱验证码以验证身份。'
    });
  }

  const localMatches = await findAccountLoginMatches(credential);
  const localUser = localMatches.length === 1 ? localMatches[0] : null;
  const accountId = localUser ? accountRegistryId(localUser) : '';

  if (!accountLoginAllowed(req, accountId || null)) {
    return res.status(429).json({ success: false, message: '登录尝试过多，请 15 分钟后重试。' });
  }

  const proxyUser = accountId ? (await findProxyAccount(accountId)) : null;
  if (!localUser || !proxyUser || !proxyUser.token) {
    recordAccountLoginFailure(req, accountId || null);
    return res.status(401).json({ success: false, message: '用户名、手机号或验证凭据不匹配。' });
  }

  if (tokenSecret && !email) {
    if (!safeEqual(tokenSecret, proxyUser.token)) {
      recordAccountLoginFailure(req, accountId);
      return res.status(401).json({ success: false, message: '用户名、手机号或验证凭据不匹配。' });
    }
  } else {
    const challenge = accountLoginChallenges.get(challengeId);
    if (email && normalizeEmail(challenge?.email || '') !== normalizeEmail(email)) {
      recordAccountLoginFailure(req, accountId);
      return res.status(400).json({ success: false, message: '验证码与当前账户不匹配。' });
    }
    const verified = verifyAccountOtpChallenge(challengeId, accountId, otpCode);
    if (!verified.ok) {
      recordAccountLoginFailure(req, accountId);
      return res.status(400).json({ success: false, message: verified.message });
    }
  }

  clearAccountLoginFailures(req, accountId);
  const sessionId = (await createAccountSession(accountId, credential?.remember === true));
  setAccountSessionCookie(res, sessionId);
  const current=subscriptionPolicy.project(proxyUser,localUser,await readPaymentOrders());
  return res.json({
    success: true,
    account: {
      user_id: localUser.username,
      role: current.principal.role,
      email: localUser.email || proxyUser.email || null,
      expiry: current.expiry || null,
      market_expiry:current.market_expiry || null,china_expiry:current.china_expiry || null,subscriptions:current.subscriptions || null
    }
  });
}));

app.post('/api/account/logout', asyncRoute(async (req, res) => {
  const resolved = (await resolveAccountSession(req));
  if (resolved) await portalStore.deleteSession(resolved.sessionId);
  clearAccountSessionCookie(res);
  return res.json({ success: true });
}));

app.get('/api/account/session', asyncRoute(requireAccount), (req, res) => {
  return res.json({
    success: true,
    account: {
      user_id: req.account.localUser.username || req.account.userId,
      role: req.account.proxyUser.role || req.account.localUser.role || 'standard',
      expiry: req.account.proxyUser.expires_at || null
    }
  });
});

app.get('/api/account/token', asyncRoute(requireAccount), (req, res) => {
  const token = String(req.account.proxyUser.token || '');
  if (!token) {
    return res.status(404).json({ success: false, message: '当前账户没有可用 Token。' });
  }
  return res.json({
    success: true,
    token,
    expires_at: req.account.proxyUser.expires_at || null
  });
});

app.get('/api/account/overview', asyncRoute(requireAccount), asyncRoute(async (req, res) => {
  const { userId, localUser, proxyUser } = req.account;
  const wsUsageUrl = process.env.PROXY_WS_USAGE_URL
    || `http://${PROXY_WS_HOST}:${PROXY_WS_PORT}/account/usage`;
  const [restUsage, wsUsage] = await Promise.all([
    fetchAccountUsage(`${PROXY_REST_URL}/v1/account/usage`, proxyUser.token),
    fetchAccountUsage(wsUsageUrl, proxyUser.token)
  ]);
  const grantState=subscriptionPolicy.project(proxyUser,localUser);
  const expiry=grantState.managed?grantState.expiry:proxyUser.expires_at || null;
  const expiryMs = expiry ? new Date(expiry).getTime() : NaN;
  const daysRemaining = Number.isNaN(expiryMs)
    ? null
    : Math.max(0, Math.ceil((expiryMs - Date.now()) / 86400000));
  return res.json({
    success: true,
    account: {
      user_id: localUser.username || userId,
      role: grantState.principal.role || proxyUser.role,
      tier: grantState.account.tier || localUser.tier,
      mode: grantState.account.mode || null,
      email: proxyUser.email || localUser.email || null,
      expiry,
      days_remaining: daysRemaining,
      token_masked: maskToken(proxyUser.token),
      subscriptions: grantState.subscriptions || null,
      market_expiry: grantState.market_expiry || null,
      china_expiry: grantState.china_expiry || null,
      capabilities: grantState.permissions || proxyUser.permissions,
      catalog_version: PRODUCT_CATALOG.version,
      catalog_sha256: PRODUCT_CATALOG_SHA256
    },
    usage: {
      rest: restUsage?.rest || null,
      ws: wsUsage?.ws || null,
      windows: {
        rest: restUsage?.window || null,
        ws: wsUsage?.window || null
      }
    },
    renewal: publicRenewalStatus((await latestRenewalFor(userId)))
  });
}));

app.post('/api/account/email', asyncRoute(requireAccount), (req, res) => {
  return res.status(410).json({
    success: false,
    error: 'account_identity_immutable',
    message: '注册邮箱是账户标识的一部分，不能在线修改。'
  });
});

// Legacy accounts registered without an email bind one here. The signed-in session already
// proves account ownership (token login); the code proves the new mailbox. Both are required.
function sessionHasNoEmail(account) {
  return !account.localUser.email && !account.proxyUser.email;
}

app.post('/api/account/email/code', asyncRoute(requireAccount), asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const email = normalizeEmail(String(req.body?.email || '').trim());
  if (!isValidEmail(email) || email.length > 254) {
    return res.status(400).json({ success: false, message: '请输入有效的邮箱地址。' });
  }
  if (!sessionHasNoEmail(req.account)) {
    return res.status(409).json({ success: false, error: 'email_already_bound', message: '账户已绑定邮箱，不能在线修改。' });
  }
  const accountId = req.account.userId;
  const ipRate = checkAccountLoginCodeIpRate(req);
  if (!ipRate.allowed) {
    res.setHeader('Retry-After', String(ipRate.retryAfter));
    return res.status(429).json({ success: false, message: '验证码发送过于频繁，请稍后重试。', retry_after: ipRate.retryAfter });
  }
  recordAccountLoginCodeIpSent(req);
  const accountRate = checkAccountLoginCodeAccountRate(req, accountId);
  if (!accountRate.allowed) {
    res.setHeader('Retry-After', String(accountRate.retryAfter));
    return res.status(429).json({ success: false, message: '验证码发送过于频繁，请稍后重试。', retry_after: accountRate.retryAfter });
  }
  cleanLoginChallenges();
  if (accountLoginChallenges.size >= 1000) {
    const oldestKey = accountLoginChallenges.keys().next().value;
    if (oldestKey) accountLoginChallenges.delete(oldestKey);
  }
  const challengeId = crypto.randomUUID();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const now = Date.now();
  accountLoginChallenges.set(challengeId, {
    id: challengeId, account_id: accountId, purpose: 'email_bind', email,
    code_hash: loginChallengeCodeHash(challengeId, 'email_bind', accountId, code),
    attempts: 0, max_attempts: ACCOUNT_LOGIN_CODE_MAX_ATTEMPTS,
    created_at: now, expires_at: now + ACCOUNT_LOGIN_CODE_TTL_MS, consumed: false
  });
  recordAccountLoginCodeAccountSent(req, accountId);
  try {
    await sendAccountLoginEmail(email, code, req.account.localUser.username || accountId);
  } catch (err) {
    accountLoginChallenges.delete(challengeId);
    console.error('Account email-bind send error:', err.message);
    return res.status(502).json({ success: false, message: '验证码邮件发送失败，请稍后重试。' });
  }
  return res.status(202).json({ success: true, challenge_id: challengeId, expires_in: Math.floor(ACCOUNT_LOGIN_CODE_TTL_MS / 1000) });
}));

app.post('/api/account/email/bind', asyncRoute(requireAccount), asyncRoute(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (!sessionHasNoEmail(req.account)) {
    return res.status(409).json({ success: false, error: 'email_already_bound', message: '账户已绑定邮箱，不能在线修改。' });
  }
  const accountId = req.account.userId;
  const challengeId = String(req.body?.challenge_id || '').trim();
  const challenge = accountLoginChallenges.get(challengeId);
  const email = challenge && challenge.account_id === accountId ? normalizeEmail(challenge.email || '') : '';
  const verified = verifyAccountOtpChallenge(challengeId, accountId, String(req.body?.code || '').trim(), 'email_bind');
  if (!verified.ok || !isValidEmail(email)) {
    return res.status(400).json({ success: false, error: verified.error || 'invalid_or_expired', message: verified.message || '验证码无效或已过期，请重新获取。' });
  }
  const users = await readPortalJSON(USERS_FILE);
  const registry = await readPortalJSON(PROXY_USERS_FILE, { users: [] });
  const saved = { email, email_verified: true, email_verified_at: new Date().toISOString() };
  for (const user of users) {
    if (accountRegistryId(user) === accountId && !user.email) Object.assign(user, saved);
  }
  const row = registry.users.find(entry => entry.user_id === accountId);
  if (!row) return res.status(409).json({ success: false, message: '账户记录不一致，请联系管理员。' });
  if (!row.email) Object.assign(row, saved);
  await writePortalJSON(USERS_FILE, users);
  await writeProxyUsersAndSync(registry);
  return res.json({ success: true, email });
}));

app.post('/api/account/renew', asyncRoute(requireAccount), identityRoute(async (req, res) => {
  const selectedTier = String(req.body?.tier || '').trim();
  if (selectedTier==='trial') return res.status(410).json({success:false,error:'product_retired',message:'Trial 已停售。'});
  const mode = String(req.body?.mode || '').trim();
  const months = Number(req.body?.months);
  if (!['basic', 'value', 'standard', 'premium'].includes(selectedTier)) {
    return res.status(400).json({ success: false, message: '请选择有效的续费套餐。' });
  }
  if (!Number.isInteger(months) || months < 1 || months > 12) {
    return res.status(400).json({ success: false, message: '续费月数必须是 1–12 个月。' });
  }
  if (selectedTier === 'value' && !TIERS.value.modes[mode]) {
    return res.status(400).json({ success: false, message: 'Value 套餐请选择 stocks 或 options 方向。' });
  }

  const pending = (await readPortalJSON(PENDING_FILE));
  const alreadyPending = pending.find(p => accountRegistryId(p) === req.account.userId && p.status === 'pending' && p.type === 'renewal');
  if (alreadyPending) {
    return res.status(409).json({ success: false, message: '该账号已有续费申请正在审核中，请等待管理员确认。', id: alreadyPending.id });
  }

  const renewDays = months * (TIERS[selectedTier].expiryDays || 30);
  const entry = {
    id: crypto.randomUUID(),
    type: 'renewal',
    username: req.account.localUser.username,
    phone: req.account.localUser.phone,
    email: req.account.localUser.email,
    account_id: req.account.userId,
    tier: selectedTier,
    ...(selectedTier === 'value' && { mode }),
    months,
    renew_days: renewDays,
    registered_at: new Date().toISOString(),
    requested_at: new Date().toISOString(),
    status: 'pending'
  };

  pending.push(entry);
  (await writePortalJSON(PENDING_FILE, pending));

  return res.status(201).json({
    success: true,
    status: 'pending',
    message: '续费申请已提交，请等待管理员确认订单。',
    renewal: publicRenewalStatus(entry)
  });
}));

// ============================================================
// PRODUCT UPDATES: public changelog + account-scoped feedback
// ============================================================
function readProductUpdates() {
  try {
    const entries = JSON.parse(fs.readFileSync(PRODUCT_UPDATES_FILE, 'utf8'));
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.id !== 'string'
      || typeof entry.title !== 'string' || typeof entry.body_html !== 'string'
      || typeof entry.date !== 'string' || !Number.isSafeInteger(entry.version) || entry.version < 1
      || !['draft', 'published', 'archived'].includes(entry.status))
      || new Set(entries.map(entry => entry.id)).size !== entries.length) {
      throw new Error('Invalid announcement store');
    }
    return entries;
  } catch (error) {
    // Only a missing store uses the legacy seed. Never overwrite corrupt history.
    if (error.code !== 'ENOENT') throw error;
    return PRODUCT_UPDATES.map(entry => ({
      ...entry,
      body_html: announcementParagraph(entry.body),
      body_en_html: announcementParagraph(entry.body_en),
      status: 'published', version: 1,
      created_at: `${entry.date}T00:00:00.000Z`,
      updated_at: `${entry.date}T00:00:00.000Z`,
      published_at: `${entry.date}T00:00:00.000Z`
    }));
  }
}

function sortedProductUpdates(entries) {
  return entries.sort((a, b) => b.date.localeCompare(a.date)
    || String(b.created_at).localeCompare(String(a.created_at)) || a.id.localeCompare(b.id));
}

function publicProductUpdate(entry) {
  const body_html = cleanAnnouncementHtml(entry.body_html);
  const body_en_html = cleanAnnouncementHtml(entry.body_en_html);
  return {
    id: entry.id, date: entry.date, tag: entry.tag || '',
    title: entry.title, title_en: entry.title_en || '',
    body_html, body_en_html,
    body: announcementText(body_html), body_en: announcementText(body_en_html)
  };
}

function validateProductUpdate(input) {
  const limits = { title: 200, title_en: 200, tag: 80, body_html: 30000, body_en_html: 30000 };
  for (const [key, limit] of Object.entries(limits)) {
    if (input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > limit)) {
      return { error: `${key} exceeds its limit or is not text.` };
    }
  }
  const date = input.date;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    return { error: '请选择有效的公告日期。' };
  }
  if (!['draft', 'published', 'archived'].includes(input.status)) return { error: 'Invalid announcement status.' };
  const body_html = cleanAnnouncementHtml(input.body_html);
  const body_en_html = cleanAnnouncementHtml(input.body_en_html);
  if (!input.title?.trim()) return { error: '请填写公告标题。' };
  if (input.status === 'published' && !announcementText(body_html)) return { error: '发布前请填写正文。' };
  return { entry: {
    title: input.title.trim(), title_en: (input.title_en || '').trim(),
    tag: (input.tag || '').trim(), date, body_html, body_en_html, status: input.status
  } };
}

function productUpdateStorageError(res) {
  return res.status(503).json({ success: false, error: 'announcement_storage_unavailable', message: '公告读取或保存失败，历史内容未被覆盖，请稍后重试。' });
}

app.get('/api/product-updates', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    return res.json({ success: true, updates: sortedProductUpdates(readProductUpdates()
      .filter(entry => entry.status === 'published')).map(publicProductUpdate) });
  } catch { return productUpdateStorageError(res); }
});

app.use('/api/admin/product-updates', requireAdmin, (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

app.get('/api/admin/product-updates', (_req, res) => {
  try {
    return res.json({ success: true, updates: sortedProductUpdates(readProductUpdates())
      .map(entry => ({ ...entry, ...publicProductUpdate(entry) })) });
  } catch { return productUpdateStorageError(res); }
});

app.post('/api/admin/product-updates', (req, res) => {
  const validation = validateProductUpdate({ ...req.body, status: req.body?.status || 'draft' });
  if (validation.error) return res.status(400).json({ success: false, message: validation.error });
  try {
    const entries = readProductUpdates();
    const now = new Date().toISOString();
    const entry = { ...validation.entry, id: `update_${crypto.randomUUID()}`, version: 1,
      created_at: now, updated_at: now, published_at: validation.entry.status === 'published' ? now : null };
    entries.push(entry);
    writeJSONAtomic(PRODUCT_UPDATES_FILE, entries);
    return res.status(201).json({ success: true, update: { ...entry, ...publicProductUpdate(entry) } });
  } catch { return productUpdateStorageError(res); }
});

app.put('/api/admin/product-updates/:id', (req, res) => {
  try {
    // Synchronous read/check/atomic-write keeps each mutation indivisible in this
    // single portal process. Version checks protect against stale admin tabs.
    const entries = readProductUpdates();
    const index = entries.findIndex(entry => entry.id === req.params.id);
    if (index < 0) return res.status(404).json({ success: false, message: '公告不存在。' });
    const previous = entries[index];
    if (req.body?.version !== previous.version) {
      return res.status(409).json({ success: false, error: 'announcement_conflict', message: '此公告已在其他页面更新，请刷新列表并重新打开，避免覆盖修改。' });
    }
    const validation = validateProductUpdate(req.body);
    if (validation.error) return res.status(400).json({ success: false, message: validation.error });
    const now = new Date().toISOString();
    const entry = { ...previous, ...validation.entry, version: previous.version + 1, updated_at: now,
      published_at: previous.published_at || (validation.entry.status === 'published' ? now : null) };
    entries[index] = entry;
    writeJSONAtomic(PRODUCT_UPDATES_FILE, entries);
    return res.json({ success: true, update: { ...entry, ...publicProductUpdate(entry) } });
  } catch { return productUpdateStorageError(res); }
});

app.get('/api/product-updates/feedback/mine', asyncRoute(requireAccount), (req, res) => {
  const entries = readJSON(PRODUCT_FEEDBACK_FILE, [])
    .filter(entry => entry.user_id === req.account.userId)
    .sort((left, right) => String(right.created_at || '').localeCompare(String(left.created_at || '')))
    .map(publicProductFeedback);
  return res.json({ success: true, feedback: entries });
});

app.post('/api/product-updates/feedback', asyncRoute(requireAccount), (req, res) => {
  if (!productFeedbackAllowed(req.account.userId)) {
    return res.status(429).json({ success: false, error: 'feedback_rate_limited', message: '留言次数已达上限，请稍后再试。' });
  }
  const message = String(req.body?.message || '').trim();
  if (!message || message.length > 2000) {
    return res.status(400).json({ success: false, error: 'invalid_feedback', message: '留言不能为空，且最多 2000 个字符。' });
  }
  const now = new Date().toISOString();
  const entry = {
    id: `feedback_${crypto.randomUUID()}`,
    user_id: req.account.userId,
    message,
    created_at: now,
    status: 'received'
  };
  const entries = readJSON(PRODUCT_FEEDBACK_FILE, []);
  entries.push(entry);
  try {
    writeJSONAtomic(PRODUCT_FEEDBACK_FILE, entries);
  } catch {
    return res.status(500).json({ success: false, error: 'feedback_persist_failed', message: '留言保存失败，请稍后重试。' });
  }
  productFeedbackAttempts.set(req.account.userId, [
    ...(productFeedbackAttempts.get(req.account.userId) || []),
    Date.now()
  ]);
  return res.status(201).json({ success: true, feedback: publicProductFeedback(entry) });
});

app.post('/api/renew', (_req, res) => {
  return res.status(410).json({
    success: false,
    message: '续费入口已迁移到账户管理中心，请先登录 /account。'
  });
});

// ============================================================
// PUBLIC: Buyer check status (by username + phone)
// ============================================================
app.post('/api/check-status', identityRoute(async (req, res) => {
  const { username, phone, email } = req.body;
  const identity = canonicalAccountIdentity({ username, phone, email });
  if (!hasCompleteAccountIdentity(identity)) {
    return res.status(400).json({ success: false, message: '请提供用户名和手机号。' });
  }

  const users = (await readPortalJSON(USERS_FILE));
  const approved = users.find(user => sameAccountIdentity(user, identity));
  if (approved) {
      // Look up proxy users.json for token + expiry
      let maskedToken = null, expiresAt = null, role = null;
      try {
        const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
        const proxyUser = (proxyData.users || []).find(u => u.user_id === accountRegistryId(approved));
        if (proxyUser?.token) {
          const t = proxyUser.token;
          maskedToken = t.slice(0, 6) + '····' + t.slice(-4);
          expiresAt = proxyUser.expires_at;
          role = proxyUser.role;
        }
      } catch (_) {}
      const tier = approved.tier || role;
      // Permanent free credentials carry no expires_at; token + role is
      // sufficient for 'approved'. Only a missing token/role means pending.
      if (!maskedToken || !role) {
        return res.json({
          success: true,
          status: 'sync_pending',
          message: '账户正在同步到数据服务；请稍后重新查询。'
        });
      }
      expiresAt = expiresAt || null;
    return res.json({
      success: true,
      status: 'approved',
      message: '账户已开通。',
      token: maskedToken,
      expiry: expiresAt,
      role,
      tier,
      current_plan: publicPlan(tier)
    });
  }

  const pending = (await readPortalJSON(PENDING_FILE));
  const entry = pending.find(p => sameAccountIdentity(p, identity));
  if (!entry) {
    return res.json({ success: true, status: 'not_found', message: '未找到注册记录。' });
  }
  if (entry.status === 'payment_pending') {
    return res.json({
      success: true,
      status: 'free_registration_available',
      message: '旧版未完成支付申请不会占用此账户组合。请重新提交 Free 注册；付费升级请在账户管理中完成。'
    });
  }

  const result = {
    success: true,
    status: entry.status,
    message: entry.status === 'pending'
        ? '审核中，请耐心等待。'
        : entry.status === 'rejected'
          ? (entry.reject_reason || '审核未通过，请联系卖家。')
          : '已通过！'
  };

  // If approved, look up token + expiry from proxy users.json
  if (entry.status === 'approved') {
    try {
      const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
      const proxyUser = (proxyData.users || []).find(u => u.user_id === accountRegistryId(entry));
      if (proxyUser?.token) {
        const t = proxyUser.token;
        result.token = t.slice(0, 6) + '····' + t.slice(-4);
        result.expiry = proxyUser.expires_at;
        result.role = proxyUser.role;
        result.tier = entry.tier || proxyUser.role;
        result.current_plan = publicPlan(result.tier);
      }
    } catch (_) {}
  }

  return res.json(result);
}));

// ============================================================
// ADMIN: Login & Logout
// ============================================================
app.post('/api/admin/login', (req, res) => {
  const rateLimit = checkAdminLoginAllowed(req);
  if (!rateLimit.allowed) {
    res.setHeader('Retry-After', String(rateLimit.retryAfter));
    return res.status(429).json({
      success: false,
      message: '登录失败过多，请稍后重试。'
    });
  }

  const adminPassword = configuredAdminPassword();
  if (!adminPassword) {
    return res.status(503).json({
      success: false,
      error: 'admin_not_configured',
      message: 'Admin authentication is not configured on this host.'
    });
  }
  const { password } = req.body || {};
  if (!password || !safeEqual(password, adminPassword)) {
    recordAdminLoginFailure(req);
    return res.status(401).json({ success: false, message: '密码错误。' });
  }

  clearAdminLoginFailures(req);
  cleanAdminSessions();
  if (adminSessions.size >= MAX_ADMIN_SESSIONS) {
    const oldestKey = adminSessions.keys().next().value;
    if (oldestKey) adminSessions.delete(oldestKey);
  }

  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  adminSessions.set(token, {
    created_at: now,
    last_active_at: now
  });
  return res.json({ success: true, token });
});

app.post('/api/admin/logout', (req, res) => {
  const token = req.headers['x-admin-token'] || req.body?.token;
  if (token && typeof token === 'string' && adminSessions.has(token)) {
    adminSessions.delete(token);
  }
  return res.json({ success: true, message: '已安全退出登录。' });
});

// ============================================================
// ADMIN: Archive refill observability (read-only)
// ============================================================
app.get('/api/admin/archive-pipeline', requireAdmin, asyncRoute(async (_req, res) => {
  try {
    res.json(await archivePipelineSnapshot());
  } catch (error) {
    console.error('Archive pipeline observation failed:', error);
    res.status(500).json({ error: 'Archive pipeline observation failed.' });
  }
}));

// ============================================================
// ADMIN: Registration email template
// ============================================================
app.get('/api/admin/email-template', requireAdmin, (_req, res) => {
  const template = readEmailTemplate();
  return res.json({
    success: true,
    template,
    placeholders: EMAIL_TEMPLATE_PLACEHOLDERS.map(name => `{{${name}}}`),
    preview: emailTemplatePreview(template)
  });
});

app.put('/api/admin/email-template', requireAdmin, (req, res) => {
  const validated = validateEmailTemplate(req.body || {});
  if (validated.error) {
    return res.status(400).json({ success: false, message: validated.error });
  }
  const saved = {
    ...validated.template,
    updated_at: new Date().toISOString()
  };
  writeJSONAtomic(EMAIL_TEMPLATE_FILE, saved);
  return res.json({
    success: true,
    message: '注册验证码邮件模板已保存。',
    template: saved,
    preview: emailTemplatePreview(saved)
  });
});

// ============================================================
// ADMIN: List pending registrations
// ============================================================
app.get('/api/admin/pending', requireAdmin, asyncRoute(async (req, res) => {
  const pending = (await readPortalJSON(PENDING_FILE));
  return res.json({ success: true, items: pending.filter(p => p.status === 'pending') });
}));

// ============================================================
// ADMIN: List all registrations (pending + approved + rejected)
// ============================================================
app.get('/api/admin/all', requireAdmin, asyncRoute(async (req, res) => {
  const pending = (await readPortalJSON(PENDING_FILE));
  const users = (await readPortalJSON(USERS_FILE));

  const all = [
    ...pending.map(p => ({ ...p, source: 'pending' })),
    ...users.map(u => ({
      username: u.username,
      phone: u.phone,
      ...(u.email && { email: u.email }),
      tier: u.role,
      status: 'approved',
      source: 'users'
    }))
  ];

  return res.json({ success: true, items: all });
}));

// ============================================================
// ADMIN: Approve a registration
// ============================================================
app.post('/api/admin/approve', requireAdmin, identityRoute(async (req, res) => {
  const { id } = req.body;
  if (!id) return res.status(400).json({ success: false, message: 'Missing id.' });

  const pending = (await readPortalJSON(PENDING_FILE));
  const entry = pending.find(p => p.id === id && ['pending', 'payment_pending'].includes(p.status));
  if (!entry) return res.status(404).json({ success: false, message: '未找到该待审核记录。' });

  if (entry.tier==='trial') return res.status(410).json({success:false,error:'product_retired',message:'Trial 已停售，不再新开通。'});
  const tierConfig = TIERS[entry.tier];
  if (!tierConfig || (entry.tier==='value' && !['stocks','options'].includes(entry.mode))) return res.status(400).json({success:false,message:'Invalid plan or scope.'});
  const isRenewal=entry.type==='renewal';
  const targetUserId=accountRegistryId(entry);
  const users=await readPortalJSON(USERS_FILE,[]);
  const local=users.find(user=>accountRegistryId(user)===targetUserId) || {};
  const registry=await readPortalJSON(PROXY_USERS_FILE,{users:[]});
  registry.users ||= [];
  const existing=registry.users.find(user=>user.user_id===targetUserId);
  if (isRenewal && !existing?.token) return res.status(409).json({success:false,message:'续费账户的现有 Token 已不存在，申请保持待审核；请先恢复原账户。'});
  let principal=existing || {user_id:targetUserId,token:crypto.randomUUID()};
  let projection;
  if (entry.tier==='test') {
    principal={...principal,role:tierConfig.role,permissions:resolvePermissions(tierConfig),expires_at:computeExpiry(tierConfig),test_user:true};
    delete principal.subscriptions;delete principal.permission_overrides;
    projection={principal,account:{...local,role:'test',tier:'test',permissions:principal.permissions}};
  } else if (entry.tier==='free') {
    const subscriptions=subscriptionPolicy.bootstrap(principal,local) || {};
    subscriptions.market={tier:'free',expires_at:null};
    projection=subscriptionPolicy.project({...principal,subscriptions},local);
  } else {
    projection=subscriptionPolicy.applyPurchase(principal,local,{tier:entry.tier,mode:entry.mode,days:entry.renew_days || tierConfig.expiryDays || 30},`approval:${entry.id}`,Date.now(),await readPaymentOrders());
  }
  principal=projection.principal;
  if (entry.email) principal.email=entry.email;
  if (entry.tier!=='test') delete principal.test_user;
  const nextLocal={...local,...projection.account,username:entry.username,phone:entry.phone || local.phone,
    email:entry.email || local.email,account_id:targetUserId};
  registry.users=registry.users.map(user=>user===existing?principal:user);
  if (!existing) registry.users.push(principal);
  const sync=await writeProxyUsersAndSyncAsync(registry);
  if (!sync.ok) return res.status(500).json({success:false,message:`数据服务注册表更新失败，申请保持待审核: ${sync.message}`});
  const index=users.findIndex(user=>accountRegistryId(user)===targetUserId);
  if (index>=0) users[index]=nextLocal;else users.push(nextLocal);
  await writePortalJSON(USERS_FILE,users);
  entry.status='approved';entry.approved_at=new Date().toISOString();delete entry.checkout_token_hash;
  await writePortalJSON(PENDING_FILE,pending);
  return res.json({success:true,message:`已批准 ${entry.username}，Token 已注册并同步到数据服务。`,
    token:principal.token,expiry:principal.expires_at || null,role:principal.role,subscriptions:principal.subscriptions});
}));

// ============================================================
// ADMIN: User email announcements
// ============================================================
// Recipients come from the shared registry's optional `email` field. Expired,
// test, and service accounts are skipped by default. SMTP credentials are
// injected through host-only environment variables and are never logged.
const ANNOUNCE_LOG_FILE = path.join(DATA_DIR, 'announce-log.jsonl');
const ANNOUNCE_SMTP_ENV_FILE = process.env.ANNOUNCE_SMTP_ENV_FILE
  || path.join(DATA_DIR, 'announce-smtp.env');
const ANNOUNCE_TEST_ID_RE = /^(perftest_|smoke_|debug_|oracle_test_)/;
const ANNOUNCE_SERVICE_IDS = new Set(['lean-live']);
const ANNOUNCE_EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ANNOUNCE_MAX_SUBJECT_LENGTH = 200;
const ANNOUNCE_MAX_BODY_LENGTH = 100_000;
const ANNOUNCE_MAX_MANUAL_RECIPIENTS = 500;
const ANNOUNCE_MAX_RECIPIENT_NAME_LENGTH = 120;
const DEFAULT_ANNOUNCE_FROM_NAME = '恺 Kai · leandata.uk';
const DEFAULT_ANNOUNCE_TEMPLATE = `Hi {user_id},

I’m writing to let you know about an update to leandata.uk.

What changed
------------
<Write one concise sentence describing the update.>

What this means for you
-----------------------
<Explain the user-visible impact, including affected endpoints or data coverage.>

Do you need to do anything?
---------------------------
<State “No action is needed” or give exact, minimal steps.>

Your current account role is {role}, and your access is valid through
{expires_date}. Unless stated above, your token, permissions, and existing
integration remain unchanged.

你好，{user_id}：

想和你同步一项 leandata.uk 更新。

更新内容
--------
<用一句简洁的话说明本次更新。>

对你的影响
----------
<说明用户可感知的变化，包括受影响的接口或数据覆盖。>

是否需要操作
------------
<明确写“无需任何操作”，或给出准确且最少的操作步骤。>

你当前的账户角色是 {role}，访问有效期至 {expires_date}。除非上文另有说明，
你的 Token、权限和现有接入方式均保持不变。

If you have any questions or notice an issue, simply reply to this email.
如有问题或发现异常，直接回复这封邮件即可。

Best,
恺 Kai
leandata.uk`;

async function resolveAnnounceRecipients(options = {}) {
  const { includeExpired = false, includeTest = false, includeService = false } = options;
  const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
  const now = Date.now();
  const reachable = [];
  const skipped = [];

  for (const user of proxyData.users || []) {
    const userId = String(user.user_id || '');
    if (!userId) continue;

    const entry = {
      user_id: userId,
      role: user.role || 'default',
      expires_at: user.expires_at || null
    };

    let reason = null;
    if (ANNOUNCE_SERVICE_IDS.has(userId) && !includeService) reason = 'service_principal';
    else if ((user.test_user || ANNOUNCE_TEST_ID_RE.test(userId)) && !includeTest) reason = 'test_user';
    else if (
      user.expires_at
      && !Number.isNaN(Date.parse(user.expires_at))
      && Date.parse(user.expires_at) <= now
      && !includeExpired
    ) reason = 'expired';

    if (reason) {
      skipped.push({ ...entry, reason });
      continue;
    }

    const email = typeof user.email === 'string' ? user.email.trim() : '';
    if (!email) {
      skipped.push({ ...entry, reason: 'no_email' });
      continue;
    }
    if (!ANNOUNCE_EMAIL_RE.test(email)) {
      skipped.push({ ...entry, reason: 'invalid_email' });
      continue;
    }
    reachable.push({ ...entry, email });
  }

  return { reachable, skipped };
}

function renderAnnounceBody(template, user) {
  const expiry = (user.expires_at || '').slice(0, 10) || 'n/a';
  return String(template)
    .replaceAll('{user_id}', user.user_id)
    .replaceAll('{role}', user.role || '')
    .replaceAll('{expires_date}', expiry);
}

function renderAnnounceSubject(subject) {
  const text = String(subject || '');
  const cut = text.indexOf(' / ');
  if (cut < 0) return `<h1 style="margin:0 0 24px;font-size:28px;line-height:1.4;font-weight:700;color:#176b72">${escapeAnnouncementText(text)}</h1>`;
  const primary = text.slice(0, cut);
  const secondary = text.slice(cut + 3).trim();
  return `<h1 style="margin:0 0 6px;font-size:28px;line-height:1.4;font-weight:700;color:#176b72">${escapeAnnouncementText(primary)}</h1>` +
    (secondary ? `<p style="margin:0 0 24px;font-size:16px;line-height:1.5;color:#5b6b6c">${escapeAnnouncementText(secondary)}</p>` : '');
}

function renderAnnounceHtml(subject, bodyHtml, user) {
  const personalized = user ? renderAnnounceBody(bodyHtml, {
    ...user, user_id: escapeAnnouncementText(user.user_id),
    role: escapeAnnouncementText(user.role),
    expires_at: escapeAnnouncementText((user.expires_at || '').slice(0, 10))
  }) : bodyHtml;
  return [
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>',
    '<body style="margin:0;padding:24px;background:#ffffff">',
    '<div style="max-width:680px;margin:0 auto">',
    EMAIL_HTML_OPEN,
    renderAnnounceSubject(subject),
    announcementEmailHtml(personalized),
    EMAIL_HTML_FOOTER,
    '</div></div></body></html>'
  ].join('');
}

function announceRecipientSnapshot(recipients) {
  const stable = recipients
    .map(({ source, user_id, email, role, expires_at }) => ({
      source: source || 'registry',
      user_id,
      email,
      role,
      expires_at
    }))
    .sort((a, b) => (
      a.email.toLowerCase().localeCompare(b.email.toLowerCase())
      || a.user_id.localeCompare(b.user_id)
    ));
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

async function resolveAnnounceSelection(input = {}) {
  // Announcements may target expired human accounts when they still have a
  // valid email address. Test accounts and service principals remain excluded.
  const registry = (await resolveAnnounceRecipients({ includeExpired: true }));
  const reachableById = new Map(registry.reachable.map(user => [user.user_id, user]));
  const skippedById = new Map(registry.skipped.map(user => [user.user_id, user]));
  const hasExplicitSelection = Object.prototype.hasOwnProperty.call(input, 'selected_user_ids');
  const rawSelectedIds = hasExplicitSelection ? input.selected_user_ids : registry.reachable.map(user => user.user_id);

  if (!Array.isArray(rawSelectedIds)) {
    return { error: 'selected_user_ids must be an array of user IDs.' };
  }
  if (rawSelectedIds.length > 10_000) {
    return { error: 'selected_user_ids contains too many entries.' };
  }

  const selectedIds = [];
  const selectedIdSet = new Set();
  for (const rawUserId of rawSelectedIds) {
    if (typeof rawUserId !== 'string' || !rawUserId.trim()) {
      return { error: 'selected_user_ids must contain only non-empty strings.' };
    }
    const userId = rawUserId.trim();
    if (!selectedIdSet.has(userId)) {
      selectedIdSet.add(userId);
      selectedIds.push(userId);
    }
  }

  const invalidSelections = [];
  const selectedRegistry = [];
  for (const userId of selectedIds) {
    const reachable = reachableById.get(userId);
    if (reachable) {
      selectedRegistry.push({ ...reachable, source: 'registry' });
      continue;
    }
    const skipped = skippedById.get(userId);
    invalidSelections.push({
      user_id: userId,
      reason: skipped?.reason || 'unknown_user'
    });
  }
  if (invalidSelections.length) {
    return {
      error: 'One or more selected registry users are unknown or ineligible.',
      errorCode: 'invalid_selected_users',
      invalidSelections
    };
  }

  const rawManual = input.manual_recipients === undefined ? [] : input.manual_recipients;
  if (!Array.isArray(rawManual)) {
    return { error: 'manual_recipients must be an array.' };
  }
  if (rawManual.length > ANNOUNCE_MAX_MANUAL_RECIPIENTS) {
    return {
      error: `manual_recipients must contain at most ${ANNOUNCE_MAX_MANUAL_RECIPIENTS} entries.`
    };
  }

  const manual = [];
  for (let index = 0; index < rawManual.length; index++) {
    const item = rawManual[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: `manual_recipients[${index}] must be an object.` };
    }
    const email = typeof item.email === 'string' ? item.email.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!ANNOUNCE_EMAIL_RE.test(email)) {
      return { error: `manual_recipients[${index}] has an invalid email address.` };
    }
    if (/[\r\n]/.test(name)) {
      return { error: `manual_recipients[${index}].name must be a single line.` };
    }
    if (name.length > ANNOUNCE_MAX_RECIPIENT_NAME_LENGTH) {
      return {
        error: `manual_recipients[${index}].name must be at most ${ANNOUNCE_MAX_RECIPIENT_NAME_LENGTH} characters.`
      };
    }
    manual.push({
      source: 'manual',
      user_id: name || email,
      name: name || null,
      email,
      role: 'manual',
      expires_at: null
    });
  }

  // A selected registry row is authoritative for its email. Manual duplicates
  // and repeated manual addresses are ignored case-insensitively.
  const recipients = [];
  const duplicateRecipients = [];
  const seenEmails = new Map();
  for (const recipient of [...selectedRegistry, ...manual]) {
    const emailKey = recipient.email.toLowerCase();
    const existing = seenEmails.get(emailKey);
    if (existing) {
      duplicateRecipients.push({
        source: recipient.source,
        user_id: recipient.user_id,
        email: recipient.email,
        reason: 'duplicate_email',
        kept_user_id: existing.user_id
      });
      continue;
    }
    seenEmails.set(emailKey, recipient);
    recipients.push(recipient);
  }

  return {
    recipients,
    skipped: registry.skipped,
    duplicateRecipients,
    selected_user_ids: selectedIds,
    manual_recipients: manual.map(({ email, name }) => ({ email, name }))
  };
}

function validateAnnounceInput(subject, body) {
  if (!subject || !body) return 'subject and body are required.';
  if (/[\r\n]/.test(subject)) return 'subject must be a single line.';
  if (subject.length > ANNOUNCE_MAX_SUBJECT_LENGTH) {
    return `subject must be at most ${ANNOUNCE_MAX_SUBJECT_LENGTH} characters.`;
  }
  if (body.length > ANNOUNCE_MAX_BODY_LENGTH) {
    return `body must be at most ${ANNOUNCE_MAX_BODY_LENGTH} characters.`;
  }
  return null;
}

function loadAnnounceSmtpEnvFile() {
  try {
    const stat = fs.statSync(ANNOUNCE_SMTP_ENV_FILE);
    if ((stat.mode & 0o077) !== 0) return {};

    const values = {};
    for (const rawLine of fs.readFileSync(ANNOUNCE_SMTP_ENV_FILE, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const splitAt = line.indexOf('=');
      const key = line.slice(0, splitAt).trim();
      let value = line.slice(splitAt + 1).trim();
      if (
        value.length >= 2
        && ((value.startsWith('"') && value.endsWith('"'))
          || (value.startsWith("'") && value.endsWith("'")))
      ) value = value.slice(1, -1);
      values[key] = value;
    }
    return values;
  } catch {
    return {};
  }
}

function announceSmtpConfig() {
  const fileEnv = loadAnnounceSmtpEnvFile();
  const SMTP_HOST = process.env.SMTP_HOST || fileEnv.SMTP_HOST;
  const SMTP_PORT = process.env.SMTP_PORT || fileEnv.SMTP_PORT;
  const SMTP_USER = process.env.SMTP_USER || fileEnv.SMTP_USER;
  const SMTP_PASSWORD = process.env.SMTP_PASSWORD || fileEnv.SMTP_PASSWORD;
  const MAIL_FROM = process.env.MAIL_FROM || fileEnv.MAIL_FROM;
  const MAIL_FROM_NAME = process.env.MAIL_FROM_NAME || fileEnv.MAIL_FROM_NAME;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASSWORD) return null;

  const port = Number(SMTP_PORT || 465);
  const from = MAIL_FROM || SMTP_USER;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !ANNOUNCE_EMAIL_RE.test(from)) return null;

  return {
    host: SMTP_HOST,
    port,
    user: SMTP_USER,
    password: SMTP_PASSWORD,
    from,
    fromName: MAIL_FROM_NAME || DEFAULT_ANNOUNCE_FROM_NAME
  };
}

function smtpResponse(socket, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('SMTP response timed out.'));
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('end', onEnd);
    };
    const onError = error => {
      cleanup();
      reject(error);
    };
    const onEnd = () => {
      cleanup();
      reject(new Error('SMTP connection closed unexpectedly.'));
    };
    const onData = chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      const complete = lines.find(line => /^\d{3} /.test(line));
      if (!complete) return;
      cleanup();
      resolve({
        code: Number(complete.slice(0, 3)),
        message: lines.filter(Boolean).join('\n')
      });
    };

    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('end', onEnd);
  });
}

async function smtpCommand(socket, command, expectedCodes) {
  const pending = smtpResponse(socket);
  socket.write(`${command}\r\n`);
  const response = await pending;
  if (!expectedCodes.includes(response.code)) {
    throw new Error(`SMTP command failed (${response.code}): ${response.message.slice(0, 300)}`);
  }
  return response;
}

function openTcpSocket(host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

function openTlsSocket(options) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ ...options, rejectUnauthorized: true });
    socket.once('secureConnect', () => resolve(socket));
    socket.once('error', reject);
  });
}

function encodeMailHeader(value) {
  const text = String(value || '');
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  return `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;
}

function wrapBase64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
}

function buildSmtpMessage({ from, fromName, to, subject, text, html }) {
  const fromHeader = fromName ? `${encodeMailHeader(fromName)} <${from}>` : from;
  if (html) {
    const boundary = `=_leandata_${crypto.randomBytes(12).toString('hex')}`;
    return [
      `From: ${fromHeader}`,
      `To: ${to}`,
      `Subject: ${encodeMailHeader(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@leandata.uk>`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(text),
      `--${boundary}`,
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(html),
      `--${boundary}--`
    ].join('\r\n');
  }
  return [
    `From: ${fromHeader}`,
    `To: ${to}`,
    `Subject: ${encodeMailHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@leandata.uk>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(text)
  ].join('\r\n');
}

async function sendSmtpMail({ config, to, subject, text, html }) {
  let socket;
  try {
    if (config.port === 465) {
      socket = await openTlsSocket({ host: config.host, port: config.port, servername: config.host });
      const greeting = await smtpResponse(socket);
      if (greeting.code !== 220) throw new Error(`SMTP greeting failed (${greeting.code}).`);
    } else {
      socket = await openTcpSocket(config.host, config.port);
      const greeting = await smtpResponse(socket);
      if (greeting.code !== 220) throw new Error(`SMTP greeting failed (${greeting.code}).`);
      await smtpCommand(socket, 'EHLO leandata.uk', [250]);
      await smtpCommand(socket, 'STARTTLS', [220]);
      socket = await openTlsSocket({ socket, servername: config.host });
    }

    await smtpCommand(socket, 'EHLO leandata.uk', [250]);
    const auth = Buffer.from(`\0${config.user}\0${config.password}`, 'utf8').toString('base64');
    await smtpCommand(socket, `AUTH PLAIN ${auth}`, [235]);
    await smtpCommand(socket, `MAIL FROM:<${config.from}>`, [250]);
    await smtpCommand(socket, `RCPT TO:<${to}>`, [250, 251]);
    await smtpCommand(socket, 'DATA', [354]);

    const message = buildSmtpMessage({
      from: config.from,
      fromName: config.fromName,
      to,
      subject,
      text,
      html
    });
    const dotStuffed = message
      .split('\r\n')
      .map(line => line.startsWith('.') ? `.${line}` : line)
      .join('\r\n');
    const accepted = smtpResponse(socket);
    socket.write(`${dotStuffed}\r\n.\r\n`);
    const response = await accepted;
    if (response.code !== 250) {
      throw new Error(`SMTP message rejected (${response.code}): ${response.message.slice(0, 300)}`);
    }

    try {
      await smtpCommand(socket, 'QUIT', [221]);
    } catch {
      // The message was already accepted; a dropped QUIT response is harmless.
    }
  } finally {
    socket?.destroy();
  }
}

function appendAnnounceLog(record) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(
      ANNOUNCE_LOG_FILE,
      JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n',
      { mode: 0o600 }
    );
    fs.chmodSync(ANNOUNCE_LOG_FILE, 0o600);
  } catch (err) {
    console.error('announce log write failed:', err.message);
  }
}

app.get('/api/admin/announce/template', requireAdmin, (_req, res) => {
  const cfg = announceSmtpConfig();
  return res.json({
    success: true,
    subject: 'leandata.uk 更新 / Service update',
    body: DEFAULT_ANNOUNCE_TEMPLATE,
    from_name: cfg?.fromName || DEFAULT_ANNOUNCE_FROM_NAME,
    placeholders: ['{user_id}', '{role}', '{expires_date}']
  });
});

// One-click conversion of a saved site announcement (product update) into an
// HTML email template. Returns the branded render for preview/fill; nothing
// is sent or persisted. Per-recipient placeholders are preserved verbatim for
// the send flow to personalize.
app.post('/api/admin/announce/from-update', requireAdmin, (req, res) => {
  const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
  if (!id) {
    return res.status(400).json({ success: false, message: '缺少公告 ID。' });
  }
  let entries;
  try {
    entries = readProductUpdates();
  } catch { return productUpdateStorageError(res); }
  const entry = entries.find(item => item && item.id === id);
  if (!entry) {
    return res.status(404).json({ success: false, message: '公告不存在。' });
  }
  const title = String(entry.title || '').trim();
  const titleEn = String(entry.title_en || '').trim();
  let subject = [title, titleEn].filter(Boolean).join(' / ');
  if (!subject) subject = 'leandata.uk 更新 / Service update';
  if (subject.length > ANNOUNCE_MAX_SUBJECT_LENGTH) subject = title || subject.slice(0, ANNOUNCE_MAX_SUBJECT_LENGTH);
  const zh = cleanAnnouncementHtml(entry.body_html);
  const en = cleanAnnouncementHtml(entry.body_en_html);
  const parts = [];
  if (zh) parts.push(zh);
  if (en) parts.push(en);
  const bodyHtml = parts.join('');
  const text = announcementText(bodyHtml).trim();
  if (!text) {
    return res.status(400).json({ success: false, message: '该公告正文为空，无法转邮件模板。' });
  }
  const validationError = validateAnnounceInput(subject, text);
  if (validationError) {
    return res.status(400).json({ success: false, message: validationError });
  }
  const html = renderAnnounceHtml(subject, bodyHtml, null);
  return res.json({
    success: true,
    subject,
    body: text,
    body_html: bodyHtml,
    html,
    htmlSha256: crypto.createHash('sha256').update(html).digest('hex'),
    source: { id: entry.id, version: entry.version, status: entry.status }
  });
});

app.get('/api/admin/announce/recipients', requireAdmin, asyncRoute(async (req, res) => {
  const { reachable, skipped } = (await resolveAnnounceRecipients({
    includeExpired: req.query.include_expired !== '0',
    includeTest: req.query.include_test === '1',
    includeService: req.query.include_service === '1'
  }));
  return res.json({
    success: true,
    reachable,
    skipped,
    recipient_snapshot: announceRecipientSnapshot(reachable),
    smtp_configured: Boolean(announceSmtpConfig())
  });
}));

app.post('/api/admin/announce/send', requireAdmin, asyncRoute(async (req, res) => {
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const body = typeof req.body?.body === 'string'
    ? req.body.body.replaceAll('\r\n', '\n').trim()
    : '';
  const testTo = typeof req.body?.test_to === 'string' ? req.body.test_to.trim() : '';
  const confirm = req.body?.confirm === true;
  const validationError = validateAnnounceInput(subject, body);
  if (validationError) {
    return res.status(400).json({ success: false, message: validationError });
  }
  if (req.body?.body_html !== undefined && (typeof req.body.body_html !== 'string'
    || req.body.body_html.length > ANNOUNCE_MAX_BODY_LENGTH)) {
    return res.status(400).json({ success: false, message: 'body_html must be text and at most 100000 characters.' });
  }
  const bodyHtml = cleanAnnouncementHtml(req.body?.body_html) || announcementParagraph(body);
  const html = renderAnnounceHtml(subject, bodyHtml);
  const htmlSha256 = crypto.createHash('sha256').update(html).digest('hex');
  const format = 'multipart/alternative';

  const selection = (await resolveAnnounceSelection(req.body || {}));
  if (selection.error) {
    return res.status(400).json({
      success: false,
      error: selection.errorCode || 'invalid_recipient_selection',
      message: selection.error,
      invalid_selections: selection.invalidSelections || []
    });
  }
  const {
    recipients,
    skipped,
    duplicateRecipients,
    selected_user_ids: selectedUserIds,
    manual_recipients: manualRecipients
  } = selection;
  const recipientSnapshot = announceRecipientSnapshot(recipients);

  // Dry run by default: report exactly what would be sent and send nothing.
  if (!testTo && !confirm) {
    if (!recipients.length) {
      return res.status(422).json({
        success: false,
        error: 'no_recipients',
        message: 'Select at least one eligible registry user or add a manual email address.',
        skipped,
        duplicate_recipients: duplicateRecipients
      });
    }
    return res.json({
      success: true,
      dry_run: true,
      format, html, html_sha256: htmlSha256,
      reachable: recipients,
      skipped,
      duplicate_recipients: duplicateRecipients,
      selected_user_ids: selectedUserIds,
      manual_recipients: manualRecipients,
      recipient_snapshot: recipientSnapshot,
      sample: recipients.length
        ? { to: recipients[0].email, text: renderAnnounceBody(body, recipients[0]), html: renderAnnounceHtml(subject, bodyHtml, recipients[0]) }
        : null
    });
  }

  const cfg = announceSmtpConfig();
  if (!cfg) {
    return res.status(503).json({
      success: false,
      error: 'announce_not_configured',
      message: 'SMTP environment is not configured on this host.'
    });
  }

  const sendMail = app.locals.announceSendMail || sendSmtpMail;

  if (testTo) {
    if (!ANNOUNCE_EMAIL_RE.test(testTo)) {
      return res.status(400).json({ success: false, message: 'invalid test_to address.' });
    }
    const previewUser = recipients[0] || { user_id: 'preview', role: '', expires_at: null };
    const results = [];
    try {
      await sendMail({
        config: cfg,
        to: testTo,
        subject,
        text: renderAnnounceBody(body, previewUser),
        html: renderAnnounceHtml(subject, bodyHtml, previewUser)
      });
      results.push({ email: testTo, status: 'sent' });
    } catch (err) {
      results.push({
        email: testTo,
        status: 'failed',
        error: String(err.message || err).slice(0, 200)
      });
    }
    appendAnnounceLog({
      subject,
      format, html_sha256: htmlSha256,
      test_to: testTo,
      recipient_snapshot: recipientSnapshot,
      results
    });
    return res.json({
      success: results[0].status === 'sent',
      format, html_sha256: htmlSha256,
      test_to: testTo,
      results,
      reachable_count: recipients.length,
      recipient_snapshot: recipientSnapshot
    });
  }

  if (!recipients.length) {
    return res.status(422).json({
      success: false,
      error: 'no_recipients',
      skipped,
      duplicate_recipients: duplicateRecipients
    });
  }
  if (req.body?.recipient_snapshot !== recipientSnapshot) {
    return res.status(409).json({
      success: false,
      error: 'recipient_snapshot_changed',
      message: 'Recipients changed or were not previewed. Run a dry preview again before sending.',
      recipient_snapshot: recipientSnapshot,
      reachable: recipients,
      skipped,
      duplicate_recipients: duplicateRecipients
    });
  }

  const results = [];
  for (const recipient of recipients) {
    try {
      await sendMail({
        config: cfg,
        to: recipient.email,
        subject,
        text: renderAnnounceBody(body, recipient),
        html: renderAnnounceHtml(subject, bodyHtml, recipient)
      });
      results.push({
        source: recipient.source,
        user_id: recipient.user_id,
        email: recipient.email,
        status: 'sent'
      });
    } catch (err) {
      results.push({
        source: recipient.source,
        user_id: recipient.user_id,
        email: recipient.email,
        status: 'failed',
        error: String(err.message || err).slice(0, 200)
      });
    }
  }

  appendAnnounceLog({
    subject,
    format, html_sha256: htmlSha256,
    recipient_snapshot: recipientSnapshot,
    selected_user_ids: selectedUserIds,
    manual_recipient_count: manualRecipients.length,
    results
  });
  const failures = results.filter(result => result.status !== 'sent').length;
  return res.json({
    success: failures === 0,
    format, html_sha256: htmlSha256,
    results,
    skipped,
    duplicate_recipients: duplicateRecipients,
    failures
  });
}));

// ============================================================
// ADMIN: Reject a registration
// ============================================================
app.post('/api/admin/reject', requireAdmin, identityRoute(async (req, res) => {
  const { id, reason } = req.body;
  if (!id) return res.status(400).json({ success: false, message: 'Missing id.' });

  const pending = (await readPortalJSON(PENDING_FILE));
  const entry = pending.find(p => p.id === id && p.status === 'pending');
  if (!entry) return res.status(404).json({ success: false, message: '未找到该待审核记录。' });

  entry.status = 'rejected';
  entry.reject_reason = reason || '审核未通过';
  entry.rejected_at = new Date().toISOString();
  (await writePortalJSON(PENDING_FILE, pending));

  return res.json({ success: true, message: `已拒绝 ${entry.username}。` });
}));

// ============================================================
// ADMIN: Delete a user from all registries (local + shared proxy registry)
// ============================================================
app.post('/api/admin/delete-user', requireAdmin, identityRoute(async (req, res) => {
  const accountId = String(req.body?.account_id || '').trim();
  if (!accountId) {
    return res.status(400).json({
      success: false,
      message: 'Missing account_id. Deletion must target one exact account.'
    });
  }

  const logs = [];

  // 1. Remove from local approved users
  const users = (await readPortalJSON(USERS_FILE));
  const userIdx = users.findIndex(user => accountRegistryId(user) === accountId);
  if (userIdx >= 0) {
    users.splice(userIdx, 1);
    (await writePortalJSON(USERS_FILE, users));
    logs.push(`Removed from local users.json`);
  }

  // 2. Remove from pending
  const pending = (await readPortalJSON(PENDING_FILE));
  const pendIdx = pending.findIndex(entry => accountRegistryId(entry) === accountId);
  if (pendIdx >= 0) {
    pending.splice(pendIdx, 1);
    (await writePortalJSON(PENDING_FILE, pending));
    logs.push(`Removed from pending.json`);
  }

  // 3. Remove from shared proxy users file.
  try {
    let proxyData = { users: [] };
    proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
    const before = (proxyData.users || []).length;
    proxyData.users = (proxyData.users || []).filter(user => user.user_id !== accountId);
    const after = proxyData.users.length;

    if (before > after) {
      const syncResult = await writeProxyUsersAndSyncAsync(proxyData);
      logs.push(`Removed from proxy registry (${before}→${after} users)`);
      logs.push(syncResult.ok ? 'local proxy registry updated' : `proxy registry update failed: ${syncResult.message}`);
    } else {
      logs.push('Not found in proxy registry');
    }
  } catch (err) {
    logs.push(`Proxy registry error: ${err.message}`);
  }

  if (logs.length === 0) {
    return res.status(404).json({ success: false, message: `Account "${accountId}" not found in any registry.` });
  }

  return res.json({ success: true, message: `Deleted account "${accountId}".`, logs });
}));

// ============================================================
// ADMIN: Verify registry — compare local approved users with shared proxy users.
// ============================================================
app.get('/api/admin/sync-verify', requireAdmin, asyncRoute(async (req, res) => {
  const result = { tc: null, ec2: null, match: false, missingOnEC2: [], extraOnEC2: [] };

  // 1. Read TC proxy users (local file)
  try {
    const tcData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
    result.tc = (tcData.users || []).map(u => u.user_id).sort();
  } catch (err) {
    return res.json({ success: false, message: `Cannot read TC proxy file: ${err.message}` });
  }

  // 2. Legacy remote check, normally disabled on Aliyun.
  if (process.env.BYPASS_SYNC === 'true') {
    return res.json({ success: true, ...result, message: 'Remote check skipped (BYPASS_SYNC=true)' });
  }

  try {
    const ec2Data = await new Promise((resolve, reject) => {
      execFile('ssh', [
        '-i', EC2_SSH_KEY,
        '-o', 'StrictHostKeyChecking=no',
        '-o', 'ConnectTimeout=10',
        EC2_HOST,
        `cat ${EC2_USERS_PATH}`
      ], { timeout: 20000 }, (err, stdout) => {
        if (err) return reject(err);
        resolve(JSON.parse(stdout));
      });
    });
    result.ec2 = (ec2Data.users || []).map(u => u.user_id).sort();
  } catch (err) {
    return res.json({ success: false, tc: result.tc, message: `Remote SSH failed: ${err.message}` });
  }

  // 3. Diff
  result.missingOnEC2 = result.tc.filter(u => !result.ec2.includes(u));
  result.extraOnEC2 = result.ec2.filter(u => !result.tc.includes(u));
  result.match = result.missingOnEC2.length === 0 && result.extraOnEC2.length === 0;

  return res.json({
    success: true,
    match: result.match,
    tcCount: result.tc.length,
    ec2Count: result.ec2.length,
    missingOnEC2: result.missingOnEC2,
    extraOnEC2: result.extraOnEC2
  });
}));

// ============================================================
// ADMIN: Force reload shared users.json
// ============================================================
app.post('/api/admin/sync-users', requireAdmin, asyncRoute(async (req, res) => {
  const logs = [];
  const log = (msg) => { logs.push(`[${new Date().toISOString()}] ${msg}`); };

  // 1. Read current proxy users.json
  let proxyData;
  try {
    proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
    const count = (proxyData.users || []).length;
    log(`Read ${count} users from proxy registry`);
  } catch (err) {
    log(`ERROR reading proxy users: ${err.message}`);
    return res.json({ success: false, logs });
  }

  // 2. REST and WS proxy services mount the same users.json locally.
  log('Reloading shared users.json (REST and WS services read the same file)...');
  const syncResult = await syncToEC2Async();
  log(syncResult.ok ? '✓ ' + syncResult.message : '✗ ' + syncResult.message);

  return res.json({
    success: syncResult.ok,
    userCount: (proxyData.users || []).length,
    logs
  });
}));

// ============================================================
// ADMIN: Usage monitoring (per-user request/WS usage from the
// shared REST+WS usage.jsonl log; read-only, never exposes tokens)
// ============================================================

const USAGE_LOG_PATH = () => process.env.USAGE_LOG_PATH
  || '/var/log/leandata-v2/usage.jsonl';
const USAGE_RETENTION_DAYS = 35;
const USAGE_REFRESH_MIN_INTERVAL_MS = 15000;
const USAGE_MAX_ROUTES_PER_USER = 128;
const USAGE_MAX_RECENT_EVENTS = 5000;
// Per-user recent error instances, so an admin opening one user's page can
// see WHAT failed (error code, message, path) instead of only a count.
const USAGE_MAX_RECENT_ERRORS_PER_USER = 50;
const USAGE_MAX_PARTIAL_LINE_BYTES = 1024 * 1024;
const ACCESS_LOG_DIR = () => process.env.ACCESS_LOG_DIR
  || '/var/log/leandata-v2/access';
const ATTRIBUTION_DEFAULT_LINES = 5000;
const ATTRIBUTION_MAX_LINES = 20000;
const ATTRIBUTION_MAX_BYTES_PER_SOURCE = 4 * 1024 * 1024;
const ATTRIBUTION_MAX_RECENT_EVENTS = 50;
const ATTRIBUTION_SCHEMA = 'request_attribution_v2';
const ATTRIBUTION_GEO_MAX_LOOKUPS = 20;
const ATTRIBUTION_GEO_LOOKUP_TIMEOUT_MS = 2500;
const ATTRIBUTION_GEO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const ATTRIBUTION_GEO_FAILURE_TTL_MS = 60 * 60 * 1000;
const attributionGeoCache = new Map();

function usageDayKey(value) {
  return new Date(value).toISOString().slice(0, 10);
}

function utcDayStartMs(value) {
  const date = new Date(value);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function usageRetentionStartMs(nowMs = Date.now()) {
  return utcDayStartMs(nowMs) - (USAGE_RETENTION_DAYS - 1) * 86400000;
}

function usageWindowStartDay(nowMs, days) {
  return usageDayKey(utcDayStartMs(nowMs) - (days - 1) * 86400000);
}

function compactUsageEvent(entry, eventMs) {
  return {
    user_id: entry.user_id || 'anonymous',
    t: entry.timestamp,
    m: eventMs,
    ev: entry.event,
    route: entry.route || undefined,
    mode: entry.mode || undefined,
    status: entry.status,
    b_out: entry.bytes_out_hint || 0
  };
}

function compactUsageError(entry, eventMs) {
  const str = (value, max) => typeof value === 'string' ? value.slice(0, max) : undefined;
  return {
    t: entry.timestamp,
    m: eventMs,
    status: entry.status,
    rate_limit: entry.status===429 ? requestDiagnostics.attribution(entry) : undefined,
    error_code: str(entry.error_code, 64),
    error: str(entry.error || entry.error_detail, 160),
    path: str(entry.path, 160),
    route: str(entry.route, 128)
  };
}

function createUsageUserState() {
  return {
    lastSeenMs: 0,
    dailyEvents: new Map(),
    roles: new Map(),
    dailyHttp: new Map(),
    dailyDiagnostics: new Map(),
    dailyBytesOut: new Map(),
    dailyErrors: new Map(),
    dailyWsSessions: new Map(),
    routes: new Map(),
    recentErrors: []
  };
}

const usageAggregator = (() => {
  let state = null; // { offset, inode, users: Map, recentEvents: Array }
  let refreshCompletedAt = 0;
  let refreshPromise = null;
  let testHooks = null;

  function parseTimestamp(value) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : 0;
  }

  function addDayValue(map, day, value) {
    map.set(day, (map.get(day) || 0) + value);
  }

  function addNestedDayValue(map, key, day, value) {
    let buckets = map.get(key);
    if (!buckets) {
      buckets = new Map();
      map.set(key, buckets);
    }
    addDayValue(buckets, day, value);
  }

  function nestedTotal(buckets) {
    let total = 0;
    for (const value of buckets.values()) total += value;
    return total;
  }

  function evictLeastUsedRoute(routes) {
    let leastRoute = null;
    let leastCount = Infinity;
    for (const [route, buckets] of routes) {
      const count = nestedTotal(buckets);
      if (count < leastCount || (count === leastCount && (leastRoute === null || route < leastRoute))) {
        leastRoute = route;
        leastCount = count;
      }
    }
    if (leastRoute !== null) routes.delete(leastRoute);
  }

  function addUserEvent(users, entry, eventMs) {
    const userId = entry.user_id || 'anonymous';
    let user = users.get(userId);
    if (!user) {
      user = createUsageUserState();
      users.set(userId, user);
    }
    const day = usageDayKey(new Date(eventMs));
    const isHttp = entry.event === 'http_request';
    const isWsSession = entry.event === 'ws_session';
    const bytesOut = Number(entry.bytes_out_hint) || 0;
    const isError = typeof entry.status === 'number' && entry.status >= 400;

    const activity = user.dailyEvents.get(day) || { events: 0, firstMs: eventMs, lastMs: eventMs };
    activity.events += 1;
    activity.firstMs = Math.min(activity.firstMs, eventMs);
    activity.lastMs = Math.max(activity.lastMs, eventMs);
    user.dailyEvents.set(day, activity);

    const role = entry.user_role || 'unknown';
    if (role !== 'unknown') addNestedDayValue(user.roles, role, day, 1);
    if (eventMs > user.lastSeenMs) user.lastSeenMs = eventMs;
    addDayValue(user.dailyBytesOut, day, bytesOut);

    if (isHttp) {
      addDayValue(user.dailyHttp, day, 1);
      let diagnostics=user.dailyDiagnostics.get(day);
      if (!diagnostics) { diagnostics=requestDiagnostics.create(); user.dailyDiagnostics.set(day,diagnostics); }
      requestDiagnostics.observe(diagnostics,entry);
      if (isError) {
        addDayValue(user.dailyErrors, day, 1);
        user.recentErrors.push(compactUsageError(entry, eventMs));
        if (user.recentErrors.length > USAGE_MAX_RECENT_ERRORS_PER_USER) {
          user.recentErrors.splice(0, user.recentErrors.length - USAGE_MAX_RECENT_ERRORS_PER_USER);
        }
      }
      const route = String(entry.route || 'unknown');
      if (!user.routes.has(route) && user.routes.size >= USAGE_MAX_ROUTES_PER_USER) {
        evictLeastUsedRoute(user.routes);
      }
      addNestedDayValue(user.routes, route, day, 1);
    } else if (isWsSession) {
      addDayValue(user.dailyWsSessions, day, 1);
    }
  }

  function ingestLine(line, users, nowMs) {
    const trimmed = line.toString('utf8').trim();
    if (!trimmed) return null;
    let entry;
    try {
      entry = JSON.parse(trimmed);
    } catch {
      return { parseError: true };
    }
    if (!entry || typeof entry !== 'object') return { parseError: true };
    const eventMs = parseTimestamp(entry.timestamp);
    if (!eventMs || eventMs < usageRetentionStartMs(nowMs)) return { skippedOld: true };
    addUserEvent(users, entry, eventMs);
    return { eventMs, event: compactUsageEvent(entry, eventMs) };
  }

  async function scanSnapshot(fd, start, snapshotSize, users, recentEvents, nowMs) {
    if (start >= snapshotSize) return { offset: start, trailingFragmentBytes: 0, partialTooLarge: false };
    const stream = fs.createReadStream(null, {
      fd,
      autoClose: false,
      start,
      end: snapshotSize - 1
    });
    let pending = Buffer.alloc(0);
    let pendingStart = start;
    let partialTooLarge = false;
    for await (const chunk of stream) {
      const buffer = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let consumed = 0;
      for (let newline = buffer.indexOf(0x0a, consumed);
        newline !== -1;
        newline = buffer.indexOf(0x0a, consumed)) {
        const result = ingestLine(buffer.subarray(consumed, newline), users, nowMs);
        if (result && result.event) recentEvents.push(result.event);
        consumed = newline + 1;
      }
      // Enforce the existing recent-event limit while reading, not only after
      // the full log has been parsed. Counters still include every record.
      if (recentEvents.length > USAGE_MAX_RECENT_EVENTS) {
        recentEvents.splice(0, recentEvents.length - USAGE_MAX_RECENT_EVENTS);
      }
      if (testHooks && typeof testHooks.afterScanChunk === 'function') {
        await testHooks.afterScanChunk({ recentEventCount: recentEvents.length });
      }
      pending = buffer.subarray(consumed);
      pendingStart += consumed;
      // Only newline-terminated records advance the offset. A final fragment is
      // reread after its newline arrives, never parsed or skipped at EOF.
      if (pending.length > USAGE_MAX_PARTIAL_LINE_BYTES) {
        partialTooLarge = true;
        stream.destroy();
        break;
      }
    }
    return {
      offset: pendingStart,
      trailingFragmentBytes: pending.length,
      partialTooLarge
    };
  }

  function createUsageState(inode) {
    return {
      offset: 0,
      inode,
      users: new Map(),
      recentEvents: [],
      trailingFragmentBytes: 0,
      partialTooLarge: false
    };
  }

  function pruneDayMap(map, firstDay) {
    for (const day of map.keys()) {
      if (day < firstDay) map.delete(day);
    }
  }

  function pruneNestedDayMap(map, firstDay) {
    for (const [key, buckets] of map) {
      pruneDayMap(buckets, firstDay);
      if (!buckets.size) map.delete(key);
    }
  }

  function pruneState(nowMs = Date.now()) {
    if (!state) return;
    const firstDay = usageDayKey(usageRetentionStartMs(nowMs));
    for (const [userId, user] of state.users) {
      pruneDayMap(user.dailyEvents, firstDay);
      pruneDayMap(user.dailyHttp, firstDay);
      pruneDayMap(user.dailyDiagnostics, firstDay);
      pruneDayMap(user.dailyBytesOut, firstDay);
      pruneDayMap(user.dailyErrors, firstDay);
      pruneDayMap(user.dailyWsSessions, firstDay);
      pruneNestedDayMap(user.roles, firstDay);
      pruneNestedDayMap(user.routes, firstDay);
      if (!user.dailyEvents.size) {
        state.users.delete(userId);
        continue;
      }
      user.lastSeenMs = 0;
      for (const activity of user.dailyEvents.values()) {
        user.lastSeenMs = Math.max(user.lastSeenMs, activity.lastMs);
      }
    }
    state.recentEvents = state.recentEvents
      .filter(event => event.m >= usageRetentionStartMs(nowMs))
      .slice(-USAGE_MAX_RECENT_EVENTS);
  }

  function openUsageSnapshot(logPath) {
    const fd = fs.openSync(logPath, 'r');
    try {
      return { fd, stat: fs.fstatSync(fd) };
    } catch (err) {
      fs.closeSync(fd);
      throw err;
    }
  }

  async function fullReload(fd, stat, nowMs) {
    // A new inode or smaller file starts with fresh aggregates and coverage.
    const fresh = createUsageState(stat.ino);
    state = fresh;
    const summary = await scanSnapshot(fd, 0, stat.size, fresh.users, fresh.recentEvents, nowMs);
    fresh.offset = summary.offset;
    fresh.trailingFragmentBytes = summary.trailingFragmentBytes;
    fresh.partialTooLarge = summary.partialTooLarge;
    pruneState(nowMs);
  }

  async function refreshNow() {
    const logPath = USAGE_LOG_PATH();
    let snapshot;
    try {
      snapshot = openUsageSnapshot(logPath);
    } catch {
      state = null; // log unavailable (e.g. local dev without the mount)
      return;
    }
    try {
      if (testHooks && typeof testHooks.afterSnapshot === 'function') {
        await testHooks.afterSnapshot({ path: logPath, size: snapshot.stat.size, inode: snapshot.stat.ino });
      }
      const nowMs = Date.now();
      if (!state || state.inode !== snapshot.stat.ino || snapshot.stat.size < state.offset) {
        await fullReload(snapshot.fd, snapshot.stat, nowMs);
        return;
      }
      if (snapshot.stat.size > state.offset) {
        const summary = await scanSnapshot(
          snapshot.fd, state.offset, snapshot.stat.size, state.users, state.recentEvents, nowMs
        );
        state.offset = summary.offset;
        state.trailingFragmentBytes = summary.trailingFragmentBytes;
        state.partialTooLarge = summary.partialTooLarge;
      }
      pruneState(nowMs);

      // Appends beyond the original boundary are deliberately left for the
      // next refresh. A replacement or truncation is different: discard this
      // snapshot's aggregates and immediately rebuild from a fresh empty state.
      let currentPathStat;
      try {
        currentPathStat = fs.statSync(logPath);
      } catch {
        state = null;
        return;
      }
      if (currentPathStat.ino !== snapshot.stat.ino || currentPathStat.size < snapshot.stat.size) {
        const replacement = openUsageSnapshot(logPath);
        try {
          await fullReload(replacement.fd, replacement.stat, Date.now());
        } finally {
          fs.closeSync(replacement.fd);
        }
      }
    } finally {
      fs.closeSync(snapshot.fd);
    }
  }

  function ensureFresh(maxAgeMs = USAGE_REFRESH_MIN_INTERVAL_MS) {
    if (refreshPromise) return refreshPromise;
    const nowMs = Date.now();
    if (state && nowMs - refreshCompletedAt < maxAgeMs) {
      pruneState(nowMs);
      return Promise.resolve();
    }
    refreshPromise = refreshNow().catch((err) => {
      console.error('Usage log refresh error:', err.message);
    }).finally(() => {
      refreshCompletedAt = Date.now();
      refreshPromise = null;
    });
    return refreshPromise;
  }

  function sumCalendarDays(map, firstDay) {
    let total = 0;
    for (const [day, value] of map) {
      if (day >= firstDay) total += value;
    }
    return total;
  }

  function activeRoles(user) {
    return [...user.roles.keys()];
  }

  function windowCounts(user, nowMs) {
    const today = usageWindowStartDay(nowMs, 1);
    const days7 = usageWindowStartDay(nowMs, 7);
    const days30 = usageWindowStartDay(nowMs, 30);
    return {
      requests_today_utc: sumCalendarDays(user.dailyHttp, today),
      requests_7d_utc: sumCalendarDays(user.dailyHttp, days7),
      requests_30d_utc: sumCalendarDays(user.dailyHttp, days30),
      ws_sessions_today_utc: sumCalendarDays(user.dailyWsSessions, today),
      ws_sessions_7d_utc: sumCalendarDays(user.dailyWsSessions, days7),
      ws_sessions_30d_utc: sumCalendarDays(user.dailyWsSessions, days30),
      bytes_out_7d_utc: sumCalendarDays(user.dailyBytesOut, days7),
      errors_7d_utc: sumCalendarDays(user.dailyErrors, days7)
    };
  }

  function publicUserRow(userId, user, nowMs) {
    return {
      user_id: userId,
      roles: activeRoles(user),
      last_seen: user.lastSeenMs ? new Date(user.lastSeenMs).toISOString() : null,
      ...windowCounts(user, nowMs)
    };
  }

  function retainedCoverage() {
    if (!state) return null;
    let firstTs = 0;
    let lastTs = 0;
    let retainedEvents = 0;
    for (const user of state.users.values()) {
      for (const activity of user.dailyEvents.values()) {
        retainedEvents += activity.events;
        if (!firstTs || activity.firstMs < firstTs) firstTs = activity.firstMs;
        if (activity.lastMs > lastTs) lastTs = activity.lastMs;
      }
    }
    return {
      first_ts: firstTs ? new Date(firstTs).toISOString() : null,
      last_ts: lastTs ? new Date(lastTs).toISOString() : null,
      retained_events: retainedEvents,
      retention_utc_calendar_days: USAGE_RETENTION_DAYS,
      trailing_fragment_bytes: state.trailingFragmentBytes,
      partial_fragment_too_large: state.partialTooLarge
    };
  }

  function diagnostics(days, userId) {
    const nowMs=Date.now(); pruneState(nowMs);
    if (!state) return null;
    const firstDay=usageWindowStartDay(nowMs,days), total=requestDiagnostics.create(), users=[];
    for (const [id,user] of state.users) {
      if (userId && id!==userId) continue;
      const aggregate=requestDiagnostics.create();
      for (const [day,value] of user.dailyDiagnostics) if (day>=firstDay) requestDiagnostics.merge(aggregate,value);
      requestDiagnostics.merge(total,aggregate);
      const summary=requestDiagnostics.summarize(aggregate);
      if (summary.rate_limits.total) users.push({user_id:id,http_requests:aggregate.http,
        rate_limits:summary.rate_limits.total,security:summary.rate_limits.categories.security||0,
        unknown:summary.rate_limits.unknown,rate:summary.rate_limits.rate});
    }
    users.sort((a,b)=>b.rate_limits-a.rate_limits || a.user_id.localeCompare(b.user_id));
    return {schema_version:1,days_utc:days,window_start_utc:firstDay,generated_at:new Date(nowMs).toISOString(),
      scope:'operational_http_log_records', ...requestDiagnostics.summarize(total),
      affected_users:users.filter(u=>u.user_id!=='anonymous').length,
      anonymous_429:users.find(u=>u.user_id==='anonymous')?.rate_limits||0,
      top_users:users.slice(0,20)};
  }

  return {
    diagnostics,
    ensureFresh,
    isAvailable: () => Boolean(state),
    coverage: () => {
      pruneState();
      return retainedCoverage();
    },
    allUsers: () => {
      pruneState();
      return state ? state.users : new Map();
    },
    publicUsers: () => {
      const nowMs = Date.now();
      pruneState(nowMs);
      const rows = [];
      if (state) {
        for (const [userId, user] of state.users) {
          if (userId === 'anonymous') continue; // auth failures without identity
          rows.push(publicUserRow(userId, user, nowMs));
        }
      }
      rows.sort((a, b) => b.requests_7d_utc - a.requests_7d_utc
        || b.ws_sessions_7d_utc - a.ws_sessions_7d_utc
        || (b.last_seen || '').localeCompare(a.last_seen || ''));
      return rows;
    },
    totals: () => {
      const nowMs = Date.now();
      pruneState(nowMs);
      const totals = createUsageUserState();
      if (state) {
        for (const user of state.users.values()) {
          for (const [day, value] of user.dailyHttp) addDayValue(totals.dailyHttp, day, value);
          for (const [day, value] of user.dailyWsSessions) addDayValue(totals.dailyWsSessions, day, value);
          for (const [day, value] of user.dailyBytesOut) addDayValue(totals.dailyBytesOut, day, value);
          for (const [day, value] of user.dailyErrors) addDayValue(totals.dailyErrors, day, value);
        }
      }
      return publicUserRow('__total__', totals, nowMs);
    },
    userDetail: (userId) => {
      if (!state) return null;
      const nowMs = Date.now();
      pruneState(nowMs);
      const user = state.users.get(userId);
      if (!user) return null;
      const days = [];
      for (let i = 13; i >= 0; i -= 1) {
        const day = usageDayKey(utcDayStartMs(nowMs) - i * 86400000);
        days.push({
          date: day,
          http: user.dailyHttp.get(day) || 0,
          ws_sessions: user.dailyWsSessions.get(day) || 0,
          bytes_out: user.dailyBytesOut.get(day) || 0,
          errors: user.dailyErrors.get(day) || 0
        });
      }
      const routes = [...user.routes.entries()]
        .map(([route, buckets]) => ({ route, count: nestedTotal(buckets) }))
        .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route))
        .slice(0, 12)
        ;
      const recentEvents = state.recentEvents
        .filter(event => event.user_id === userId)
        .sort((a, b) => b.m - a.m)
        .slice(0, 20)
        .map(({ user_id, m, ...event }) => event);
      const recentErrors = [...user.recentErrors]
        .sort((a, b) => (b.m || 0) - (a.m || 0))
        .slice(0, 20)
        .map(({ m, ...event }) => event);
      return {
        user_id: userId,
        roles: activeRoles(user),
        ...windowCounts(user, nowMs),
        diagnostics: diagnostics(7,userId),
        daily_14d: days,
        top_routes: routes,
        recent_events: recentEvents,
        recent_errors: recentErrors
      };
    },
    __resetForTest: () => {
      state = null;
      refreshCompletedAt = 0;
      refreshPromise = null;
      testHooks = null;
    },
    __setTestHooks: (hooks) => { testHooks = hooks || null; }
  };
})();

async function readRegistryUsersSafe() {
  try {
    const data = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
    return Array.isArray(data.users) ? data.users : [];
  } catch (error) {
    if (process.env.PORTAL_BACKEND === 'postgres') throw error;
    return [];
  }
}

function registryRoleCounts(registryUsers) {
  const counts = {};
  let expired = 0;
  const nowMs = Date.now();
  for (const user of registryUsers) {
    const role = user.role || 'unknown';
    counts[role] = (counts[role] || 0) + 1;
    const expiresMs = user.expires_at ? Date.parse(user.expires_at) : NaN;
    if (Number.isFinite(expiresMs) && expiresMs < nowMs) expired += 1;
  }
  return { counts, expired };
}

// BEGIN_EDGE_USAGE_HELPERS
// Kept in the account server so the existing single-server-file deploy contract applies.
const edgeUsage = (() => {
  const fs = require('node:fs/promises');
  const counters = ['completed', 'http_errors', 'interrupted', 'unknown', 'bytes_written', 'pending'];
  function validateUsage(data, days) {
    if (!data || data.schema_version !== 1 || data.available !== true || data.days !== days ||
        data.byte_semantics !== 'gateway_write_accepted_not_client_receipt' || data.retention_days !== 90 ||
        typeof data.full_window_covered !== 'boolean' || !Array.isArray(data.users) || data.users.length > 1000) throw new Error('Invalid usage schema');
    for (const key of ['recording_since_utc', 'observed_at_utc', 'window_start_utc']) {
      if (typeof data[key] !== 'string' || data[key].length > 40 || !Number.isFinite(Date.parse(data[key]))) throw new Error('Invalid usage time');
    }
    const seen = new Set();
    const users = data.users.map(row => {
      if (!row || typeof row.user_id !== 'string' || !row.user_id.length || row.user_id.length > 256 || seen.has(row.user_id)) throw new Error('Invalid usage identity');
      seen.add(row.user_id);
      const out = { user_id: row.user_id };
      for (const key of counters) {
        if (!Number.isSafeInteger(row[key]) || row[key] < 0) throw new Error('Invalid usage count');
        out[key] = row[key];
      }
      return out;
    });
    return { schema_version: 1, available: true, days, users, byte_semantics: data.byte_semantics,
      retention_days: 90, full_window_covered: data.full_window_covered,
      recording_since_utc: data.recording_since_utc, observed_at_utc: data.observed_at_utc, window_start_utc: data.window_start_utc };
  }
  function createReader(env = process.env, fetcher = globalThis.fetch) {
    return async function readUsage(days) {
      if (![1, 7, 30, 90].includes(days)) throw new Error('Invalid usage window');
      if (!env.EDGE_USAGE_BASE_URL || !env.EDGE_USAGE_TOKEN_FILE) throw new Error('Usage not configured');
      const base = new URL(env.EDGE_USAGE_BASE_URL);
      if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw new Error('Invalid usage origin');
      const stat = await fs.stat(env.EDGE_USAGE_TOKEN_FILE);
      if (!stat.isFile() || stat.size > 4096) throw new Error('Invalid usage credential file');
      const token = (await fs.readFile(env.EDGE_USAGE_TOKEN_FILE, 'utf8')).trim();
      if (token.length < 32 || token.length > 256 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid usage credential');
      const url = new URL('/v1/edge/usage', base); url.searchParams.set('days', String(days));
      const response = await fetcher(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (response.status !== 200 || !response.headers.get('content-type')?.includes('application/json')) {
        await response.body?.cancel(); throw new Error('Usage upstream unavailable');
      }
      const chunks = []; let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length; if (size > 1024 * 1024) throw new Error('Usage response bound exceeded');
        chunks.push(Buffer.from(chunk));
      }
      return validateUsage(JSON.parse(Buffer.concat(chunks).toString('utf8')), days);
    };
  }
  function registerEdgeUsage(app, requireAdmin, reader = createReader()) {
    app.get('/api/admin/usage/edge', (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); }, requireAdmin, async (req, res) => {
      const raw = req.query.days === undefined ? '7' : req.query.days;
      if (typeof raw !== 'string' || !['1','7','30','90'].includes(raw) || Object.keys(req.query).some(k => k !== 'days')) {
        return res.status(400).json({ success: false, available: false, message: 'Invalid UTC day window' });
      }
      try { return res.json({ success: true, ...await reader(Number(raw)) }); }
      catch { return res.status(503).json({ success: false, available: false, message: 'Edge usage unavailable; no zero-usage conclusion' }); }
    });
  }
  return { createReader, validateUsage, registerEdgeUsage };
})();
// END_EDGE_USAGE_HELPERS
edgeUsage.registerEdgeUsage(app, requireAdmin);

app.get('/api/admin/usage/diagnostics', requireAdmin, asyncRoute(async (req,res) => {
  res.set('Cache-Control','private, no-store');
  const days=req.query.days===undefined ? '1' : req.query.days;
  if (typeof days!=='string' || !['1','7','30'].includes(days) || Object.keys(req.query).some(k=>k!=='days')) {
    return res.status(400).json({success:false,message:'Invalid UTC day window'});
  }
  await usageAggregator.ensureFresh();
  const diagnostics=usageAggregator.diagnostics(Number(days));
  if (!diagnostics) return res.status(503).json({success:false,available:false,message:'Usage log unavailable; no zero-traffic conclusion'});
  return res.json({success:true,available:true,log_coverage:usageAggregator.coverage(),diagnostics});
}));

app.get('/api/admin/usage/overview', requireAdmin, asyncRoute(async (_req, res) => {
  await usageAggregator.ensureFresh();
  const registryUsers = (await readRegistryUsersSafe());
  const roleInfo = registryRoleCounts(registryUsers);
  const registryById = new Map(registryUsers.map(u => [u.user_id, u]));

  // Recent registrations: approved portal accounts plus pending history.
  const portalUsers = (await readPortalJSON(USERS_FILE, []));
  const pendingItems = (await readPortalJSON(PENDING_FILE, []));
  const registrations = [
    ...portalUsers.map(u => ({
      username: u.username,
      account_id: u.account_id || u.username,
      phone: u.phone,
      email: u.email || undefined,
      tier: u.tier || u.role,
      registered_at: u.registered_at,
      status: 'approved',
      source: 'users'
    })),
    ...pendingItems.map(p => ({
      username: p.username,
      account_id: p.account_id || p.username,
      phone: p.phone,
      email: p.email || undefined,
      tier: p.tier,
      registered_at: p.registered_at,
      status: p.status,
      type: p.type || 'registration',
      source: 'pending'
    }))
  ];
  registrations.sort((a, b) => String(b.registered_at || '').localeCompare(String(a.registered_at || '')));
  const recentRegistrations = registrations.slice(0, 12).map(item => {
    const registryEntry = registryById.get(item.account_id);
    return {
      ...item,
      role: registryEntry ? registryEntry.role : undefined,
      expires_at: registryEntry ? registryEntry.expires_at : undefined
    };
  });

  const usageRows = usageAggregator.publicUsers();
  const nowMs = Date.now();
  const activeUsers = { today_utc: 0, last_7_utc_days: 0, last_30_utc_days: 0 };
  for (const row of usageRows) {
    if (row.requests_today_utc > 0 || row.ws_sessions_today_utc > 0) activeUsers.today_utc += 1;
    if (row.requests_7d_utc > 0 || row.ws_sessions_7d_utc > 0) activeUsers.last_7_utc_days += 1;
    if (row.requests_30d_utc > 0 || row.ws_sessions_30d_utc > 0) activeUsers.last_30_utc_days += 1;
  }

  return res.json({
    success: true,
    generated_at: new Date(nowMs).toISOString(),
    log_available: usageAggregator.isAvailable(),
    log_coverage: usageAggregator.coverage(),
    registry: {
      total: registryUsers.length,
      expired: roleInfo.expired,
      roles: roleInfo.counts
    },
    active_users: activeUsers,
    totals: usageAggregator.totals(),
    users: usageRows.slice(0, 200),
    recent_registrations: recentRegistrations
  });
}));

app.get('/api/admin/usage/user', requireAdmin, asyncRoute(async (req, res) => {
  const userId = String(req.query.id || '').trim();
  if (!userId || userId.length > 128) {
    return res.status(400).json({ success: false, message: 'Missing or invalid id.' });
  }
  await usageAggregator.ensureFresh();
  const detail = usageAggregator.userDetail(userId);
  if (!detail) {
    return res.status(404).json({ success: false, message: 'No usage recorded for this user in the retained window.' });
  }
  const registryEntry = (await readRegistryUsersSafe()).find(u => u.user_id === userId) || null;
  return res.json({
    success: true,
    registry: registryEntry ? {
      role: registryEntry.role,
      expires_at: registryEntry.expires_at || null
    } : null,
    ...detail
  });
}));

app.get('/api/admin/users/search', requireAdmin, asyncRoute(async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q || q.length > 128) {
    return res.status(400).json({ success: false, message: 'Missing or invalid query.' });
  }
  await usageAggregator.ensureFresh();
  const matchesQuery = (values) => values.some(v => typeof v === 'string' && v.toLowerCase().includes(q));

  const registryUsers = (await readRegistryUsersSafe());
  const portalUsers = (await readPortalJSON(USERS_FILE, []));
  const results = new Map();

  const upsert = (userId, patch) => {
    if (!results.has(userId)) {
      results.set(userId, { user_id: userId, sources: [] });
    }
    const row = results.get(userId);
    Object.assign(row, patch, { sources: [...new Set([...row.sources, ...(patch.sources || [])])] });
    delete row.sources_dup;
  };

  for (const user of registryUsers) {
    if (matchesQuery([user.user_id])) {
      upsert(user.user_id, {
        role: user.role,
        expires_at: user.expires_at || null,
        sources: ['registry']
      });
    }
  }
  for (const user of portalUsers) {
    const accountId = user.account_id || user.username;
    if (matchesQuery([user.username, user.phone, user.email, accountId])) {
      upsert(accountId, {
        username: user.username,
        phone: user.phone,
        email: user.email || undefined,
        tier: user.tier || user.role,
        registered_at: user.registered_at || null,
        sources: ['portal_users']
      });
    }
  }
  for (const item of (await readPortalJSON(PENDING_FILE, []))) {
    if (matchesQuery([item.username, item.phone, item.email])) {
      upsert(item.account_id || item.username, {
        username: item.username,
        phone: item.phone,
        email: item.email || undefined,
        tier: item.tier,
        registered_at: item.registered_at || null,
        registration_status: item.status,
        sources: ['pending']
      });
    }
  }

  const usageByUser = new Map(usageAggregator.publicUsers().map(row => [row.user_id, row]));
  const items = [...results.values()].slice(0, 20).map(row => {
    const usage = usageByUser.get(row.user_id);
    return {
      ...row,
      usage: usage ? {
        requests_today_utc: usage.requests_today_utc,
        requests_7d_utc: usage.requests_7d_utc,
        last_seen: usage.last_seen
      } : null
    };
  });
  return res.json({ success: true, query: q, count: items.length, items });
}));

// ============================================================
// ADMIN: Payments & CRM Overview
// ============================================================
app.get('/api/admin/payments/overview', requireAdmin, asyncRoute(async (_req, res) => {
  await usageAggregator.ensureFresh();
  const allOrders = await readPaymentOrders();
  const registryUsers = (await readRegistryUsersSafe());
  const portalUsers = (await readPortalJSON(USERS_FILE, []));
  const pendingItems = (await readPortalJSON(PENDING_FILE, []));
  const usageByUser = new Map(usageAggregator.publicUsers().map(row => [row.user_id, row]));
  const registryById = new Map(registryUsers.map(u => [u.user_id, u]));

  // Revenue calculation
  const revenue = { CNY: 0, USD: 0, CAD: 0 };
  let completedCount = 0;
  let pendingCount = 0;
  let cancelledCount = 0;
  const paidUserIds = new Set();

  for (const order of allOrders) {
    const isPaid = order.status === 'COMPLETED' || order.payment_status === 'PAID';
    if (isPaid) {
      completedCount++;
      const uid = order.user_id || accountRegistryId(order.registration);
      if (uid) paidUserIds.add(uid);
      const charge = order.provider_charge || {};
      const currency = charge.currency || order.bundle?.currency || 'CNY';
      const minor = Number(charge.amount_minor || order.bundle?.amount_cny_fen || 0);
      const major = minor / 100;
      if (currency === 'USD') revenue.USD += major;
      else if (currency === 'CAD') revenue.CAD += major;
      else revenue.CNY += major;
    } else if (order.status === 'CANCELLED') {
      cancelledCount++;
    } else {
      pendingCount++;
    }
  }

  // Format orders list with user context
  const ordersList = allOrders.map(order => {
    const uid = order.user_id || accountRegistryId(order.registration) || order.registration?.username || '';
    const regUser = registryById.get(uid);
    const pUser = portalUsers.find(u => (u.account_id || u.username) === uid);
    const charge = order.provider_charge || {};
    const currency = charge.currency || order.bundle?.currency || 'CNY';
    const minor = Number(charge.amount_minor || order.bundle?.amount_cny_fen || 0);
    const amountDisplay = `${(minor / 100).toFixed(2)} ${currency}`;

    let daysRemaining = null;
    if (regUser?.expires_at) {
      const expMs = Date.parse(regUser.expires_at);
      if (Number.isFinite(expMs)) {
        daysRemaining = Math.ceil((expMs - Date.now()) / 86400000);
      }
    }

    return {
      id: order.id,
      user_id: uid,
      username: pUser?.username || order.registration?.username || uid,
      email: pUser?.email || order.registration?.email || undefined,
      phone: pUser?.phone || order.registration?.phone || undefined,
      kind: order.kind || 'registration',
      bundle_id: order.bundle?.id || order.bundle_id || 'unknown',
      bundle_name: order.bundle?.name || order.bundle?.id || 'Unknown',
      tier: order.bundle?.tier || 'standard',
      months: order.bundle?.months || 1,
      amount_display: amountDisplay,
      currency,
      provider: order.provider,
      payment_method: order.payment_method,
      status: order.status,
      payment_status: order.payment_status,
      created_at: order.created_at,
      paid_at: order.paid_at || null,
      completed_at: order.completed_at || null,
      last_error: order.last_error || null,
      current_role: regUser?.role || pUser?.tier || null,
      days_remaining: daysRemaining
    };
  }).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

  // Unified user dictionary for segmentation
  const userMap = new Map();
  const registerUserRecord = (id, base) => {
    if (!id) return;
    if (!userMap.has(id)) userMap.set(id, { user_id: id, sources: [] });
    const u = userMap.get(id);
    Object.assign(u, base);
    if (base.source && !u.sources.includes(base.source)) u.sources.push(base.source);
  };

  for (const p of portalUsers) {
    const id = p.account_id || p.username;
    registerUserRecord(id, {
      username: p.username,
      phone: p.phone,
      email: p.email,
      tier: p.tier || p.role || 'free',
      registered_at: p.registered_at,
      source: 'portal_users'
    });
  }

  for (const r of registryUsers) {
    registerUserRecord(r.user_id, {
      role: r.role,
      expires_at: r.expires_at,
      token_present: Boolean(r.token),
      source: 'registry'
    });
  }

  for (const pend of pendingItems) {
    const id = pend.account_id || pend.username;
    registerUserRecord(id, {
      username: pend.username,
      phone: pend.phone,
      email: pend.email,
      tier: pend.tier,
      registered_at: pend.registered_at,
      registration_status: pend.status,
      source: 'pending'
    });
  }

  // Enrich user metrics
  const nowMs = Date.now();
  const allAudienceUsers = [...userMap.values()].map(u => {
    const usage = usageByUser.get(u.user_id) || {};
    const regUser = registryById.get(u.user_id);
    const expStr = u.expires_at || regUser?.expires_at;
    let daysRemaining = null;
    if (expStr) {
      const expMs = Date.parse(expStr);
      if (Number.isFinite(expMs)) daysRemaining = Math.ceil((expMs - nowMs) / 86400000);
    }
    const role = u.role || regUser?.role || u.tier || 'free';
    const isPaid = paidUserIds.has(u.user_id) || ['standard', 'premium', 'basic', 'value'].includes(role);
    const userOrders = allOrders.filter(o => (o.user_id || accountRegistryId(o.registration)) === u.user_id);
    const completedOrders = userOrders.filter(o => o.status === 'COMPLETED' || o.payment_status === 'PAID');
    const unpaidOrders = userOrders.filter(o => o.status !== 'COMPLETED' && o.payment_status !== 'PAID');

    return {
      user_id: u.user_id,
      username: u.username || u.user_id,
      phone: u.phone,
      email: u.email,
      role,
      tier: u.tier || role,
      registered_at: u.registered_at,
      expires_at: expStr,
      days_remaining: daysRemaining,
      is_paid: isPaid,
      orders_count: userOrders.length,
      paid_orders_count: completedOrders.length,
      has_unpaid_order: unpaidOrders.length > 0 && !isPaid,
      requests_today: usage.requests_today_utc || 0,
      requests_7d: usage.requests_7d_utc || 0,
      requests_30d: usage.requests_30d_utc || 0,
      ws_7d: usage.ws_sessions_7d_utc || 0,
      errors_7d: usage.errors_7d_utc || 0,
      last_seen: usage.last_seen || null
    };
  });

  // Segments
  const segments = [
    {
      id: 'high_intent_trial',
      name: '高活跃 Free 用户 (Active Free)',
      badge: 'warn',
      description: 'Free 长期有效；近 7 天有实际调用（API ≥ 5 次或有 WS 会话）的未付费用户',
      users: allAudienceUsers.filter(u => !u.is_paid && (u.requests_7d >= 5 || u.ws_7d > 0)),
      template: {
        subject: '【LeanData 数据服务】查看适合您的付费数据套餐',
        body: `尊敬的 {{username}}，\n\n感谢您近期使用 LeanData 市场数据服务！系统监测到您在近期研究中调用了较多行情请求。\n\n您可以按需选择股票或期权历史数据套餐。Premium 另含已支持的财务数据、REST 新闻历史和加密订单簿。具体权限和运行限制以产品目录及账户用量页为准。Free 长期有效，升级完全自愿。\n\n欢迎登录控制台（https://leandata.uk/account.html）升级您的套餐。\n如有任何定制数据需求，欢迎随时回复本邮件。`
      }
    },
    {
      id: 'abandoned_checkout',
      name: '弃单未支付 (Abandoned Checkout)',
      badge: 'danger',
      description: '已在收银台下单但未完成支付的用户，可能遇到支付问题或需要协助',
      users: allAudienceUsers.filter(u => u.has_unpaid_order),
      template: {
        subject: '【LeanData】您的订单尚未完成支付，需要协助吗？',
        body: `尊敬的 {{username}}，\n\n我们注意到您近期在 LeanData 发起了订阅订单但尚未完成支付。\n\n如果您在结账过程中遇到了支付方式（支付宝 / 信用卡）或网络问题，或者对套餐权限有任何疑问，请直接回复本邮件，我们的技术团队将第一时间为您协助解决。\n\n您也可以直接访问：https://leandata.uk/checkout.html 重新选择支付。`
      }
    },
    {
      id: 'expiring_soon',
      name: '订阅即将到期 (Expiring Soon ≤ 3天)',
      badge: 'warn',
      description: '已授予的付费订阅剩余 ≤ 3 天或最近刚过期；Free 基线长期有效',
      users: allAudienceUsers.filter(u => ['basic','value','standard','premium','china'].includes(u.role) && u.days_remaining !== null && u.days_remaining <= 3 && u.days_remaining >= -7),
      template: {
        subject: '【LeanData】您的付费订阅权益即将到期',
        body: `尊敬的 {{username}}，\n\n您的 LeanData 一项付费订阅权益即将在近期到期。Free 基线长期有效；China 和美股订阅分别到期，互不影响。需要继续使用该付费权益时，可在账户中心选择续费：\n👉 登录续费：https://leandata.uk/account.html\n\n现售套餐、价格和有效期均以账户中心的产品目录为准。`
      }
    },
    {
      id: 'paid_vip',
      name: '已付费客户 (Paid Active)',
      badge: 'ok',
      description: '已成功付费的高价值客户，重点做好满意度维护与新功能宣贯',
      users: allAudienceUsers.filter(u => u.is_paid),
      template: {
        subject: '【LeanData 客户关怀】近期服务体验与新功能升级通知',
        body: `尊敬的 {{username}}，\n\n感谢您一直以来对 LeanData 的支持与信任！\n\n我们近期对底层 WebSocket 网关及历史行情缓存集群进行了进一步优化，延迟与稳定性均有显著提升。\n如果您在日常使用中有任何新需求、特定标的覆盖或希望优化的功能，请随时回复本邮件与我们交流。`
      }
    },
    {
      id: 'all_with_email',
      name: '全量有效邮箱 (All Valid Emails)',
      badge: 'info',
      description: '所有已登记有效邮箱的注册用户',
      users: allAudienceUsers.filter(u => Boolean(u.email && u.email.includes('@'))),
      template: {
        subject: '【LeanData】产品更新与服务通告',
        body: `尊敬的用户，\n\n感谢您关注 LeanData 市场数据服务。以下是本期最新产品进展与服务说明：\n\nhttps://leandata.uk/updates.html`
      }
    }
  ];

  return res.json({
    success: true,
    kpis: {
      total_users: allAudienceUsers.length,
      paid_users_count: paidUserIds.size,
      paid_orders_count: completedCount,
      pending_orders_count: pendingCount,
      cancelled_orders_count: cancelledCount,
      conversion_rate: allAudienceUsers.length > 0 ? `${((paidUserIds.size / allAudienceUsers.length) * 100).toFixed(1)}%` : '0%',
      revenue
    },
    orders: ordersList,
    segments: segments.map(s => ({
      id: s.id,
      name: s.name,
      badge: s.badge,
      description: s.description,
      count: s.users.length,
      users: s.users,
      template: s.template
    }))
  });
}));

// ============================================================
// ADMIN: User 360 Object-wise Detail
// ============================================================
app.get('/api/admin/crm/user', requireAdmin, asyncRoute(async (req, res) => {
  const userId = String(req.query.id || '').trim();
  if (!userId || userId.length > 128) {
    return res.status(400).json({ success: false, message: 'Missing or invalid id.' });
  }
  await usageAggregator.ensureFresh();
  const usageDetail = usageAggregator.userDetail(userId);
  const registryUsers = (await readRegistryUsersSafe());
  const registryEntry = registryUsers.find(u => u.user_id === userId) || null;
  const portalUsers = (await readPortalJSON(USERS_FILE, []));
  const portalUser = portalUsers.find(u => (u.account_id || u.username) === userId) || null;
  const pendingItems = (await readPortalJSON(PENDING_FILE, []));
  const pendingItem = pendingItems.find(p => (p.account_id || p.username) === userId) || null;
  const allOrders = await readPaymentOrders();
  const userOrders = allOrders.filter(o => (o.user_id || accountRegistryId(o.registration)) === userId || o.registration?.username === userId);
  const bulkOrders = (await readPortalJSON(BULK_ORDERS_FILE, [])).filter(b => b.username === userId);
  const feedbacks = readJSON(PRODUCT_FEEDBACK_FILE, []).filter(f => f.account_id === userId || f.username === userId);

  if (!registryEntry && !portalUser && !pendingItem && !usageDetail && userOrders.length === 0) {
    return res.status(404).json({ success: false, message: 'User not found across registry, accounts, or usage.' });
  }

  // Calculate days remaining
  const current=registryEntry?subscriptionPolicy.project(registryEntry,portalUser || {},allOrders):null;
  const expStr=current?.managed?current.expiry:registryEntry?.expires_at || portalUser?.expires_at || null;
  let daysRemaining = null;
  let isActive = Boolean(registryEntry?.token && subscriptionPolicy.isActive(registryEntry));
  if (expStr) {
    const expMs = Date.parse(expStr);
    if (Number.isFinite(expMs)) {
      daysRemaining = Math.ceil((expMs - Date.now()) / 86400000);
      isActive = Boolean(registryEntry?.token && subscriptionPolicy.isActive(registryEntry));
    }
  }

  // Mask token
  let tokenMasked = null;
  if (registryEntry?.token) {
    const t = registryEntry.token;
    tokenMasked = t.length > 10 ? `${t.slice(0, 6)}····${t.slice(-4)}` : '••••••••';
  }

  // Calculate spent
  const totalSpent = { CNY: 0, USD: 0, CAD: 0 };
  let completedCount = 0;
  for (const o of userOrders) {
    if (o.status === 'COMPLETED' || o.payment_status === 'PAID') {
      completedCount++;
      const charge = o.provider_charge || {};
      const currency = charge.currency || o.bundle?.currency || 'CNY';
      const minor = Number(charge.amount_minor || o.bundle?.amount_cny_fen || 0);
      const major = minor / 100;
      if (currency === 'USD') totalSpent.USD += major;
      else if (currency === 'CAD') totalSpent.CAD += major;
      else totalSpent.CNY += major;
    }
  }

  // Error diagnostics summary from usage detail
  const recentEvents = usageDetail?.recent_events || [];
  const errorEvents = recentEvents.filter(ev => typeof ev.status === 'number' && ev.status >= 400);
  const statusCounts = {};
  for (const ev of errorEvents) {
    const st = String(ev.status);
    statusCounts[st] = (statusCounts[st] || 0) + 1;
  }

  const profile = {
    user_id: userId,
    username: portalUser?.username || pendingItem?.username || userId,
    phone: portalUser?.phone || pendingItem?.phone || null,
    email: portalUser?.email || pendingItem?.email || null,
    role: current?.principal.role || registryEntry?.role || portalUser?.tier || 'free',
    tier: current?.account.tier || portalUser?.tier || registryEntry?.role || 'free',
    registered_at: portalUser?.registered_at || pendingItem?.registered_at || null,
    expires_at: expStr,
    days_remaining: daysRemaining,
    is_active: isActive,
    token_present: Boolean(registryEntry?.token),
    token_masked: tokenMasked,
    permissions: current?.permissions || registryEntry?.permissions || null,
    subscriptions:current?.subscriptions || null,market_expiry:current?.market_expiry || null,china_expiry:current?.china_expiry || null,
    sources: [
      ...(registryEntry ? ['registry'] : []),
      ...(portalUser ? ['portal_users'] : []),
      ...(pendingItem ? ['pending'] : []),
      ...(usageDetail ? ['usage_logs'] : [])
    ]
  };

  return res.json({
    success: true,
    profile,
    payments: {
      total_spent: totalSpent,
      total_orders_count: userOrders.length,
      paid_orders_count: completedCount,
      orders: userOrders.map(o => {
        const charge = o.provider_charge || {};
        const currency = charge.currency || o.bundle?.currency || 'CNY';
        const minor = Number(charge.amount_minor || o.bundle?.amount_cny_fen || 0);
        return {
          id: o.id,
          bundle_id: o.bundle?.id || o.bundle_id || 'unknown',
          bundle_name: o.bundle?.name || o.bundle?.id || 'Unknown',
          tier: o.bundle?.tier || 'standard',
          months: o.bundle?.months || 1,
          amount_display: `${(minor / 100).toFixed(2)} ${currency}`,
          currency,
          provider: o.provider,
          payment_method: o.payment_method,
          status: o.status,
          payment_status: o.payment_status,
          created_at: o.created_at,
          paid_at: o.paid_at || null,
          completed_at: o.completed_at || null,
          last_error: o.last_error || null
        };
      }).sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    },
    usage: usageDetail ? {
      requests_today_utc: usageDetail.requests_today_utc,
      requests_7d_utc: usageDetail.requests_7d_utc,
      requests_30d_utc: usageDetail.requests_30d_utc,
      ws_sessions_today_utc: usageDetail.ws_sessions_today_utc,
      ws_sessions_7d_utc: usageDetail.ws_sessions_7d_utc,
      ws_sessions_30d_utc: usageDetail.ws_sessions_30d_utc,
      bytes_out_7d_utc: usageDetail.bytes_out_7d_utc,
      errors_7d_utc: usageDetail.errors_7d_utc,
      daily_14d: usageDetail.daily_14d,
      top_routes: usageDetail.top_routes,
      recent_events: usageDetail.recent_events
    } : null,
    error_diagnostics: {
      errors_7d_utc: usageDetail?.errors_7d_utc || 0,
      recent_error_events: errorEvents,
      status_counts: statusCounts
    },
    bulk_orders: bulkOrders,
    feedback: feedbacks
  });
}));

app.post('/api/admin/users/extend-expiry', requireAdmin, identityRoute(async (req, res) => {
  const { user_id, days } = req.body;
  const daysToAdd = Number(days);
  if (!user_id || !Number.isInteger(daysToAdd) || daysToAdd <= 0 || daysToAdd > 365) {
    return res.status(400).json({ success: false, message: 'Invalid user_id or days.' });
  }

  let updatedExpiry = null;
  try {
    await withUsersLock(async () => {
      const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
      const user = (proxyData.users || []).find(u => u.user_id === user_id);
      if (!user) {
        const error = new Error('User not found in proxy registry.');
        error.status = 404;
        throw error;
      }

      const portalUsers=await readPortalJSON(USERS_FILE,[]);
      const index=portalUsers.findIndex(u=>accountRegistryId(u)===user_id);
      const state=subscriptionPolicy.extend(user,index>=0?portalUsers[index]:{},daysToAdd,req.body.group,await readPaymentOrders());
      proxyData.users[proxyData.users.indexOf(user)]=state.principal;updatedExpiry=state.extended_expiry;
      const sync=await writeProxyUsersAndSyncAsync(proxyData);if(!sync.ok) throw new Error('Subscription publication failed');
      if(index>=0){portalUsers[index]=state.account;await writePortalJSON(USERS_FILE,portalUsers);}
    });
  } catch (error) {
    return res.status(error.status === 404 ? 404 : 500).json({
      success: false,
      message: error.status === 404 ? 'User not found in proxy registry.' : 'Unable to update user.'
    });
  }

  return res.json({ success: true, user_id, expires_at: updatedExpiry, message: `已成功为 ${user_id} 延期 ${daysToAdd} 天。` });
}));

app.post('/api/admin/users/set-role', requireAdmin, identityRoute(async (req, res) => {
  const { user_id, role } = req.body;
  if (typeof user_id !== 'string' || !user_id || typeof role !== 'string' || !Object.hasOwn(TIERS, role)) {
    return res.status(400).json({ success: false, message: 'Invalid user_id or role.' });
  }

  if(role==='trial') return res.status(410).json({success:false,error:'product_retired',message:'Trial 已停售。'});
  const tierDef = TIERS[role];
  let updatedRole = null;
  try {
    await withUsersLock(async () => {
      const proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
      const user = (proxyData.users || []).find(u => u.user_id === user_id);
      if (!user) {
        const error = new Error('User not found in proxy registry.');
        error.status = 404;
        throw error;
      }

      const portalUsers=await readPortalJSON(USERS_FILE,[]);
      const index=portalUsers.findIndex(u=>accountRegistryId(u)===user_id);
      const local=index>=0?portalUsers[index]:{};
      let state;
      if(role==='test') {
        const principal={...user,role:'test',permissions:structuredClone(tierDef.permissions),expires_at:computeExpiry(tierDef),test_user:true};
        delete principal.subscriptions;delete principal.permission_overrides;
        state={principal,account:{...local,tier:'test',role:'test',permissions:principal.permissions}};
      } else state=subscriptionPolicy.changeTier(user,local,role,req.body.mode,await readPaymentOrders());
      proxyData.users[proxyData.users.indexOf(user)]=state.principal;updatedRole=state.principal.role;
      const sync=await writeProxyUsersAndSyncAsync(proxyData);if(!sync.ok) throw new Error('Subscription publication failed');
      if(index>=0){portalUsers[index]=state.account;await writePortalJSON(USERS_FILE,portalUsers);}
    });
  } catch (error) {
    return res.status(error.status === 404 ? 404 : 500).json({
      success: false,
      message: error.status === 404 ? 'User not found in proxy registry.' : 'Unable to update user.'
    });
  }

  return res.json({ success: true, user_id, role: updatedRole, message: `已成功将 ${user_id} 的权限调整为 ${role}。` });
}));


// ============================================================
// ADMIN: Pseudonymous request attribution
//
// Both files are mounted read-only from leandata-v2. This endpoint deliberately
// returns only the daily HMAC fingerprints emitted by REST and WS; it never
// returns raw source IPs, credentials, Authorization values, or query strings.
// ============================================================

function utcDayString(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function boundedAttributionLines(value) {
  const parsed = Number.parseInt(String(value || ''), 10);
  if (!Number.isFinite(parsed)) return ATTRIBUTION_DEFAULT_LINES;
  return Math.min(Math.max(parsed, 100), ATTRIBUTION_MAX_LINES);
}

function cleanAttributionHash(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(normalized) ? normalized : '';
}

function cleanCredentialFingerprint(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return normalized === 'none' ? normalized : cleanAttributionHash(normalized);
}

function cleanSourceIp(value) {
  const normalized = String(value || '').trim();
  return normalized.length <= 45 && net.isIP(normalized) ? normalized : '';
}

function isPublicSourceIp(value) {
  if (net.isIP(value) === 4) {
    const octets = value.split('.').map(Number);
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 0 || b === 168)) return false;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return false;
    if (a === 203 && b === 0) return false;
    return true;
  }
  if (net.isIP(value) === 6) {
    const normalized = value.toLowerCase();
    return normalized !== '::1'
      && !normalized.startsWith('fc')
      && !normalized.startsWith('fd')
      && !normalized.startsWith('fe80:')
      && !normalized.startsWith('2001:db8:');
  }
  return false;
}

function cleanLocationPart(value, maxLength) {
  return typeof value === 'string'
    ? value.replace(/[\r\n\t]/g, ' ').trim().slice(0, maxLength)
    : '';
}

async function lookupAttributionLocation(sourceIp) {
  if (!isPublicSourceIp(sourceIp)) {
    return { state: 'not_lookupable', label: '保留或内网地址' };
  }
  const cached = attributionGeoCache.get(sourceIp);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let result = { state: 'unavailable', label: '位置未知' };
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), ATTRIBUTION_GEO_LOOKUP_TIMEOUT_MS);
    try {
      const response = await fetch(`https://ipwho.is/${encodeURIComponent(sourceIp)}`, {
        headers: { accept: 'application/json' },
        signal: controller.signal
      });
      const body = response.ok ? await response.json() : null;
      if (body && body.success !== false) {
        const country = cleanLocationPart(body.country, 80);
        const region = cleanLocationPart(body.region, 80);
        const city = cleanLocationPart(body.city, 80);
        const parts = [country, region, city].filter((value, index, values) => value && values.indexOf(value) === index);
        if (parts.length) {
          result = {
            state: 'available',
            country: country || null,
            region: region || null,
            city: city || null,
            label: parts.join(' · ')
          };
        }
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    // Location is best-effort only; access attribution remains available.
  }
  attributionGeoCache.set(sourceIp, {
    value: result,
    expiresAt: Date.now() + (result.state === 'available'
      ? ATTRIBUTION_GEO_CACHE_TTL_MS
      : ATTRIBUTION_GEO_FAILURE_TTL_MS)
  });
  return result;
}

async function attachAttributionLocations(records) {
  const sourceIps = [...new Set(records.map(record => record.source_ip).filter(Boolean))]
    .slice(0, ATTRIBUTION_GEO_MAX_LOOKUPS);
  const locations = new Map(await Promise.all(sourceIps.map(async sourceIp => [
    sourceIp,
    await lookupAttributionLocation(sourceIp)
  ])));
  for (const record of records) {
    record.source_location = locations.get(record.source_ip)
      || { state: 'deferred', label: '本页未查询' };
  }
}

function attributionFilters(req) {
  const candidateDay = String(req.query.day || '').trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(candidateDay) ? candidateDay : utcDayString();
  const statusCandidate = Number.parseInt(String(req.query.status || ''), 10);
  const status = Number.isInteger(statusCandidate) && statusCandidate >= 100 && statusCandidate <= 599
    ? statusCandidate
    : null;
  const pathValue = String(req.query.path || '').trim().slice(0, 160);
  const path = pathValue.startsWith('/') && !pathValue.includes('?') ? pathValue : '';
  return {
    day,
    lines: boundedAttributionLines(req.query.lines),
    status,
    path,
    sourceIp: cleanSourceIp(req.query.source_ip),
    credentialHash: cleanCredentialFingerprint(req.query.credential_hash),
    uaCategory: String(req.query.ua_category || '').trim().toLowerCase().slice(0, 40)
  };
}

async function readAttributionLines(logPath, lines) {
  let handle;
  try {
    handle = await fs.promises.open(logPath, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return { state: 'unavailable', scannedLines: 0, truncated: false, lines: [] };
    }
    const bytes = Math.min(stat.size, ATTRIBUTION_MAX_BYTES_PER_SOURCE);
    const start = stat.size - bytes;
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, start);
    let text = buffer.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const firstNewline = text.indexOf('\n');
      text = firstNewline === -1 ? '' : text.slice(firstNewline + 1);
    }
    const completeLines = text.split('\n');
    if (completeLines.length && completeLines[completeLines.length - 1] === '') completeLines.pop();
    return {
      state: 'available',
      scannedLines: Math.min(completeLines.length, lines),
      truncated: start > 0,
      lines: completeLines.slice(-lines)
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { state: 'missing', scannedLines: 0, truncated: false, lines: [] };
    }
    return { state: 'unavailable', scannedLines: 0, truncated: false, lines: [] };
  } finally {
    if (handle) await handle.close();
  }
}

function attributionRecord(entry, transport, day) {
  if (!entry || typeof entry !== 'object' || entry.attribution_schema !== ATTRIBUTION_SCHEMA) return null;
  const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : null;
  if (!timestamp || timestamp.slice(0, 10) !== day) return null;
  const sourceIp = cleanSourceIp(entry.source_ip);
  const sourceIpHash = cleanAttributionHash(entry.source_ip_hash);
  const credentialHash = cleanCredentialFingerprint(entry.credential_hash);
  if (!sourceIp || !sourceIpHash || !credentialHash) return null;
  const status = Number(entry.status);
  return {
    timestamp,
    transport,
    event: String(entry.event || 'unknown').slice(0, 64),
    method: transport === 'http' ? String(entry.method || '').slice(0, 16) || null : null,
    path: transport === 'http' ? String(entry.path || '').slice(0, 160) || null : null,
    mode: transport === 'ws' ? String(entry.mode || '').slice(0, 64) || null : null,
    status: Number.isFinite(status) ? status : 0,
    user_id: typeof entry.user_id === 'string' ? entry.user_id.slice(0, 128) : null,
    user_role: typeof entry.user_role === 'string' ? entry.user_role.slice(0, 64) : null,
    source_ip: sourceIp,
    source_ip_hash: sourceIpHash,
    credential_hash: credentialHash,
    ua_category: typeof entry.ua_category === 'string' ? entry.ua_category.slice(0, 40) : 'unknown'
  };
}

function matchesAttributionFilters(record, filters) {
  return (!filters.status || record.status === filters.status)
    && (!filters.path || record.path === filters.path)
    && (!filters.sourceIp || record.source_ip === filters.sourceIp)
    && (!filters.credentialHash || record.credential_hash === filters.credentialHash)
    && (!filters.uaCategory || record.ua_category === filters.uaCategory);
}

function attributionTopRows(records, key) {
  const rows = new Map();
  for (const record of records) {
    const value = record[key];
    if (!value) continue;
    const row = rows.get(value) || { value, count: 0, errors: 0, last_seen: null };
    row.count += 1;
    if (record.status >= 400) row.errors += 1;
    if (!row.last_seen || record.timestamp > row.last_seen) row.last_seen = record.timestamp;
    rows.set(value, row);
  }
  return [...rows.values()]
    .sort((a, b) => b.count - a.count || b.errors - a.errors || a.value.localeCompare(b.value))
    .slice(0, 12);
}

app.get('/api/admin/attribution', requireAdmin, asyncRoute(async (req, res) => {
  const filters = attributionFilters(req);
  const accessPath = path.join(ACCESS_LOG_DIR(), `access-${filters.day}.jsonl`);
  const [accessSource, usageSource] = await Promise.all([
    readAttributionLines(accessPath, filters.lines),
    readAttributionLines(USAGE_LOG_PATH(), filters.lines)
  ]);
  const records = [];
  for (const line of accessSource.lines) {
    try {
      const record = attributionRecord(JSON.parse(line), 'http', filters.day);
      if (record && matchesAttributionFilters(record, filters)) records.push(record);
    } catch {
      // A concurrent writer or an older malformed line is ignored.
    }
  }
  for (const line of usageSource.lines) {
    try {
      const record = attributionRecord(JSON.parse(line), 'ws', filters.day);
      if (record && matchesAttributionFilters(record, filters)) records.push(record);
    } catch {
      // A concurrent writer or an older malformed line is ignored.
    }
  }

  records.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
  await attachAttributionLocations(records);
  const statusCounts = {};
  let errors = 0;
  for (const record of records) {
    statusCounts[String(record.status)] = (statusCounts[String(record.status)] || 0) + 1;
    if (record.status >= 400) errors += 1;
  }

  return res.json({
    success: true,
    schema_version: 'request_attribution_summary_v2',
    fingerprint_day: filters.day,
    filters,
    summary: {
      total: records.length,
      errors,
      unique_source_ips: new Set(records.map(record => record.source_ip_hash)).size,
      unique_credentials: new Set(records.map(record => record.credential_hash)).size,
      unique_ua_categories: new Set(records.map(record => record.ua_category)).size,
      status_counts: statusCounts
    },
    sources: {
      access: {
        state: accessSource.state,
        scanned_lines: accessSource.scannedLines,
        byte_window_truncated: accessSource.truncated
      },
      usage: {
        state: usageSource.state,
        scanned_lines: usageSource.scannedLines,
        byte_window_truncated: usageSource.truncated
      }
    },
    top_source_ips: attributionTopRows(records, 'source_ip_hash'),
    top_credentials: attributionTopRows(records, 'credential_hash'),
    ua_categories: attributionTopRows(records, 'ua_category').map(row => ({
      category: row.value,
      count: row.count,
      errors: row.errors,
      last_seen: row.last_seen
    })),
    recent_events: records.slice(0, ATTRIBUTION_MAX_RECENT_EVENTS)
  });
}));

// ============================================================
// ORIGINAL: Generate token (for approved users)
// ============================================================
app.post('/api/generate-token', identityRoute(async (req, res) => {
  const { username, phone } = req.body || {};

  if (!username || !phone) {
    return res.status(400).json({ success: false, message: 'Username and phone are required.' });
  }

  const localUsers = (await readPortalJSON(USERS_FILE));
  const identity = canonicalAccountIdentity({ username, phone });
  const validCustomer = localUsers.find(user => sameAccountIdentity(user, identity));

  if (!validCustomer) {
    return res.status(401).json({ success: false, message: 'User not found or payment pending.' });
  }

  try {
    var proxyData = { users: [] };
    proxyData = (await readPortalJSON(PROXY_USERS_FILE, { users: [] }));
    if (!proxyData.users) proxyData.users = [];

    const accountId = accountRegistryId(validCustomer);

    // Apply login/verification rate limits to generate-token as well
    if (!accountLoginAllowed(req, accountId || null)) {
      return res.status(429).json({ success: false, message: '登录或验证尝试过多，请 15 分钟后重试。' });
    }

    const existing = proxyData.users.find(u => u.user_id === accountId);
    const existingToken = existing?.token || null;

    // A known approved local account still needs ownership proof before any new token issue, return, or renewal
    const proof = (await verifyAccountOwnershipProof(req, accountId, existingToken));
    if (!proof.ok) {
      recordAccountLoginFailure(req, accountId);
      return res.status(403).json({
        success: false,
        error: 'account_authentication_required',
        message: proof.message || '该账户需要所有权证明（当前 Token、已登录 Session 或邮箱验证码）以查看或签发 Token。'
      });
    }

    clearAccountLoginFailures(req, accountId);

    if (existingToken) {
      const current=subscriptionPolicy.project(existing,validCustomer,await readPaymentOrders());
      const tier = current.account.tier || existing.role;
      return res.json({
        success: true,
        message: 'Token 已存在。',
        token: existing.token,
        expiry: current.expiry || null,
        subscriptions:current.subscriptions || null,
        role: current.principal.role,
        tier,
        current_plan: publicPlan(tier)
      });
    }

    const restored=subscriptionPolicy.restore(validCustomer,existing,await readPaymentOrders());
    const token=crypto.randomUUID();
    const newProxyUser={...restored.principal,token,user_id:accountId,
      ...(validCustomer.email?{email:validCustomer.email}:{})};
    proxyData.users=proxyData.users.filter(user=>user.user_id!==accountId);
    proxyData.users.push(newProxyUser);
    const syncResult=await writeProxyUsersAndSyncAsync(proxyData);
    if (!syncResult.ok) throw new Error('Credential publication failed');
    const index=localUsers.indexOf(validCustomer);localUsers[index]=restored.account;
    await writePortalJSON(USERS_FILE,localUsers);
    return res.json({success:true,token,expiry:newProxyUser.expires_at || null,role:newProxyUser.role,
      tier:restored.account.tier,current_plan:publicPlan(restored.account.tier),subscriptions:newProxyUser.subscriptions,syncOk:true});
  } catch (err) {
    console.error('Error updating proxy registry:', err);
    return res.status(500).json({ success: false, message: 'Failed to register token on the data proxy server.' });
  }
}));

// ============================================================
// Status API — serves real-time health + historical uptime/latency
// Data file: data/status.json (auto-created, persisted across restarts)
// ============================================================

const STATUS_FILE = path.join(DATA_DIR, 'status.json');
const PROXY_REST_URL = process.env.PROXY_REST_URL
  || (IS_CLOUD_HOST ? 'http://localhost:8766' : 'http://100.82.194.120:8766');
const PROXY_RT_URL   = process.env.PROXY_RT_URL   || 'https://rt-api.leandata.uk';
const PROXY_WS_HOST  = process.env.PROXY_WS_HOST || '127.0.0.1';
const PROXY_WS_PORT  = process.env.PROXY_WS_PORT || 8767;
const STATUS_PROBE_TIMEOUT_MS = Math.max(100, Math.min(Number(process.env.STATUS_PROBE_TIMEOUT_MS) || 3000, 10000));
const ARCHIVE_INGEST_SPOOL_PATH = process.env.ARCHIVE_INGEST_SPOOL_PATH || '/var/spool/leandata-archive';
const ARCHIVE_WRITER_URL = String(process.env.ARCHIVE_WRITER_URL || '').replace(/\/+$/, '');
const ARCHIVE_READER_URL = String(process.env.ARCHIVE_READER_URL || '').replace(/\/+$/, '');
const ARCHIVE_RECONCILIATION_TOKEN = String(process.env.ARCHIVE_RECONCILIATION_TOKEN || '').trim();
const ARCHIVE_PIPELINE_TIMEOUT_MS = Math.max(100, Math.min(Number(process.env.ARCHIVE_PIPELINE_TIMEOUT_MS) || 3000, 10000));
const ARCHIVE_PIPELINE_MAX_ENTRIES = Math.max(128, Math.min(Number(process.env.ARCHIVE_PIPELINE_MAX_ENTRIES) || 4096, 16384));
const ARCHIVE_GAPFILL_CONTROL_ROOT = process.env.ARCHIVE_GAPFILL_CONTROL_ROOT || '/var/lib/leandata-gapfill';
const ARCHIVE_GAPFILL_EXECUTOR_MODE = String(process.env.ARCHIVE_GAPFILL_EXECUTOR_MODE || 'not_installed');
const ARCHIVE_GAPFILL_AUDIT_MAX_BYTES = 1024 * 1024;

function archivePipelineSpoolSnapshot(root) {
  const result = {
    state: 'unavailable', truncated: false, totalBytes: null, pendingPairs: null,
    pendingPayloadBytes: null, orphanPayloads: null, orphanMetadata: null,
    partialFiles: null, invalidMetadata: null, legacyMetadata: null,
    directReceipts: null, replayReceipts: null, oldestQueuedAt: null, detail: null
  };
  try {
    if (!fs.existsSync(root)) return { ...result, detail: 'Archive ingest spool directory is not mounted.' };
    const payloads = new Map();
    const metadata = new Map();
    let totalBytes = 0;
    let partialFiles = 0;
    let invalidMetadata = 0;
    let legacyMetadata = 0;
    let oldestQueuedAt = null;
    const entries = fs.readdirSync(root, { withFileTypes: true });
    if (entries.length > ARCHIVE_PIPELINE_MAX_ENTRIES) result.truncated = true;
    for (const entry of entries.slice(0, ARCHIVE_PIPELINE_MAX_ENTRIES)) {
      if (!entry.isFile()) continue;
      const filePath = path.join(root, entry.name);
      const stat = fs.statSync(filePath);
      totalBytes += stat.size;
      if (entry.name.endsWith('.partial')) { partialFiles += 1; continue; }
      if (entry.name.endsWith('.payload')) {
        payloads.set(entry.name.slice(0, -'.payload'.length), stat.size);
        continue;
      }
      if (!entry.name.endsWith('.meta.json')) continue;
      const id = entry.name.slice(0, -'.meta.json'.length);
      metadata.set(id, true);
      try {
        const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const valid = value
          && value.schema_version === 1
          && Number.isInteger(value.payload_bytes)
          && value.payload_bytes >= 0
          && typeof value.payload_sha256 === 'string'
          && /^[a-f0-9]{64}$/i.test(value.payload_sha256);
        if (!valid) invalidMetadata += 1;
        if (value && value.schema_version !== 1) legacyMetadata += 1;
        if (typeof value?.queued_at === 'string' && (!oldestQueuedAt || value.queued_at < oldestQueuedAt)) {
          oldestQueuedAt = value.queued_at;
        }
      } catch (_) {
        invalidMetadata += 1;
      }
    }
    const countReceipts = (directory) => {
      const receiptRoot = path.join(root, directory);
      if (!fs.existsSync(receiptRoot)) return 0;
      const receiptEntries = fs.readdirSync(receiptRoot, { withFileTypes: true });
      if (receiptEntries.length > ARCHIVE_PIPELINE_MAX_ENTRIES) result.truncated = true;
      return receiptEntries.slice(0, ARCHIVE_PIPELINE_MAX_ENTRIES)
        .filter(entry => entry.isFile() && entry.name.endsWith('.receipt.json')).length;
    };
    const paired = [...payloads.keys()].filter(id => metadata.has(id));
    return {
      ...result, state: 'available', totalBytes, pendingPairs: paired.length,
      pendingPayloadBytes: paired.reduce((sum, id) => sum + (payloads.get(id) || 0), 0),
      orphanPayloads: [...payloads.keys()].filter(id => !metadata.has(id)).length,
      orphanMetadata: [...metadata.keys()].filter(id => !payloads.has(id)).length,
      partialFiles, invalidMetadata, legacyMetadata,
      directReceipts: countReceipts('direct-receipts'),
      replayReceipts: countReceipts('receipts'), oldestQueuedAt
    };
  } catch (_) {
    return { ...result, detail: 'Archive ingest spool inventory failed.' };
  }
}

function archiveCoverageAuditSnapshot(root) {
  const result = {
    state: 'not_observed', auditId: null, reportSha256: null, fileSha256: null,
    scope: null, inputHashes: null, summary: null, gapIntervals: null, detail: null
  };
  try {
    const auditsRoot = path.join(root, 'audits');
    if (!fs.existsSync(auditsRoot)) return { ...result, detail: 'No coverage audit evidence is mounted.' };
    const candidates = fs.readdirSync(auditsRoot, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._-]{2,95}$/.test(entry.name))
      .map(entry => ({ id: entry.name, report: path.join(auditsRoot, entry.name, 'report.json') }))
      .filter(entry => fs.existsSync(entry.report))
      .slice(0, ARCHIVE_PIPELINE_MAX_ENTRIES);
    if (!candidates.length) return { ...result, detail: 'No coverage audit report is available.' };
    const latest = candidates.map(entry => ({ ...entry, mtime: fs.statSync(entry.report).mtimeMs }))
      .sort((left, right) => right.mtime - left.mtime || right.id.localeCompare(left.id))[0];
    const stat = fs.statSync(latest.report);
    if (stat.size > ARCHIVE_GAPFILL_AUDIT_MAX_BYTES) {
      return { ...result, state: 'unavailable', detail: 'Coverage audit report exceeds bounded Admin read size.' };
    }
    const payload = JSON.parse(fs.readFileSync(latest.report, 'utf8'));
    if (!payload || typeof payload !== 'object' || payload.kind !== 'leandata_canonical_coverage_audit'
      || payload.read_only !== true || !payload.summary || typeof payload.summary !== 'object') {
      return { ...result, state: 'unavailable', detail: 'Coverage audit report has an invalid contract.' };
    }
    const schemas = payload.summary.schemas;
    const eod = schemas?.eod;
    const oi = schemas?.oi;
    if (!eod || !oi || !Number.isSafeInteger(eod.missing_cells) || !Number.isSafeInteger(oi.missing_cells)
      || !Array.isArray(payload.scope?.sessions) || !payload.inputs || typeof payload.report_sha256 !== 'string') {
      return { ...result, state: 'unavailable', detail: 'Coverage audit report is incomplete.' };
    }
    return {
      state: 'available', auditId: latest.id, reportSha256: payload.report_sha256,
      fileSha256: crypto.createHash('sha256').update(fs.readFileSync(latest.report)).digest('hex'),
      scope: { start: payload.scope.start, end: payload.scope.end, sessions: payload.scope.sessions.length },
      inputHashes: {
        coverageSnapshot: payload.inputs.coverage_snapshot_sha256,
        universe: payload.inputs.universe_manifest_sha256,
        marketHours: payload.inputs.market_hours_sha256
      },
      summary: {
        expectedSymbols: payload.summary.expected_symbols,
        expectedSessions: payload.summary.expected_sessions,
        eodMissing: eod.missing_cells,
        oiMissing: oi.missing_cells,
        eodKnownEmpty: eod.known_empty_cells,
        oiKnownEmpty: oi.known_empty_cells
      },
      gapIntervals: Array.isArray(payload.gap_intervals) ? payload.gap_intervals.length : null,
      detail: null
    };
  } catch (_) {
    return { ...result, state: 'unavailable', detail: 'Coverage audit evidence inventory failed.' };
  }
}

function archiveGapfillControlSnapshot(root) {
  const result = {
    state: 'not_observed', executorMode: ARCHIVE_GAPFILL_EXECUTOR_MODE,
    manifests: 0, admitted: 0, terminal: 0, idempotentReplays: 0,
    activeRuns: 0, outcomes: {}, lastEventAt: null, latestRun: null, detail: null
  };
  try {
    if (!fs.existsSync(root)) return { ...result, detail: 'Gapfill control root is not mounted.' };
    result.state = 'available';
    const ledgerPath = path.join(root, 'admission-ledger.jsonl');
    const active = new Set();
    if (fs.existsSync(ledgerPath)) {
      const stat = fs.statSync(ledgerPath);
      if (stat.size > 4 * 1024 * 1024) return { ...result, state: 'unavailable', detail: 'Gapfill ledger exceeds bounded Admin read size.' };
      const lines = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n').filter(Boolean);
      if (lines.length > ARCHIVE_PIPELINE_MAX_ENTRIES) return { ...result, state: 'unavailable', detail: 'Gapfill ledger exceeds bounded Admin event count.' };
      for (const line of lines) {
        const event = JSON.parse(line);
        if (!event || typeof event !== 'object' || typeof event.event !== 'string' || typeof event.run_id !== 'string') {
          return { ...result, state: 'unavailable', detail: 'Gapfill ledger event is invalid.' };
        }
        result.lastEventAt = typeof event.recorded_at === 'string' ? event.recorded_at : result.lastEventAt;
        if (event.event === 'admitted') { result.admitted += 1; active.add(event.run_id); }
        if (event.event === 'terminal') {
          result.terminal += 1;
          active.delete(event.run_id);
          if (typeof event.outcome === 'string') result.outcomes[event.outcome] = (result.outcomes[event.outcome] || 0) + 1;
          result.latestRun = { runId: event.run_id, outcome: event.outcome || 'unknown' };
        }
        if (event.event === 'idempotent_replay') result.idempotentReplays += 1;
      }
    }
    result.activeRuns = active.size;
    const manifestsRoot = path.join(root, 'manifests');
    if (fs.existsSync(manifestsRoot)) {
      result.manifests = fs.readdirSync(manifestsRoot, { withFileTypes: true })
        .slice(0, ARCHIVE_PIPELINE_MAX_ENTRIES).filter(entry => entry.isDirectory() && fs.existsSync(path.join(manifestsRoot, entry.name, 'manifest.json'))).length;
    }
    return result;
  } catch (_) {
    return { ...result, state: 'unavailable', detail: 'Gapfill control evidence inventory failed.' };
  }
}

async function fetchPipelineHealth(url) {
  if (!url) return null;
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), ARCHIVE_PIPELINE_TIMEOUT_MS);
    const response = await fetch(`${url}/health`, { signal: controller.signal });
    return response.ok ? await response.json() : null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchArchiveReconciliation(url) {
  if (!url || !ARCHIVE_RECONCILIATION_TOKEN) return null;
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), ARCHIVE_PIPELINE_TIMEOUT_MS);
    const response = await fetch(`${url}/v1/reconciliation`, {
      headers: { 'X-Leandata-Reconciliation-Token': ARCHIVE_RECONCILIATION_TOKEN },
      signal: controller.signal
    });
    return response.ok ? await response.json() : null;
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchArchiveProgress(url) {
  if (!url || !ARCHIVE_RECONCILIATION_TOKEN) return null;
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), ARCHIVE_PIPELINE_TIMEOUT_MS);
    const response = await fetch(`${url}/v1/archive-progress`, {
      headers: { 'X-Leandata-Reconciliation-Token': ARCHIVE_RECONCILIATION_TOKEN },
      signal: controller.signal
    });
    if (!response.ok) return null;
    const value = await response.json();
    const progress = value?.progress;
    const allowed = ['total', 'accounted', 'completed', 'skipped_existing', 'skipped_no_data', 'failed', 'deferred'];
    if (value?.schema !== 'leandata_archive_progress_v1' || !progress
      || !allowed.every(key => Number.isSafeInteger(progress[key]) && progress[key] >= 0)
      || progress.accounted > progress.total || !Number.isSafeInteger(value?.capacity?.free_bytes)) return null;
    return {
      observedAt: value.observed_at_utc,
      unit: value.unit,
      container: value.container,
      progress: {
        start: progress.start, end: progress.end, total: progress.total, accounted: progress.accounted,
        completed: progress.completed, skippedExisting: progress.skipped_existing,
        skippedNoData: progress.skipped_no_data, failed: progress.failed, deferred: progress.deferred,
        archiveMode: progress.archive_mode, coverageMode: progress.coverage_mode
      },
      capacity: { freeBytes: value.capacity.free_bytes },
      universe: value.universe
    };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function archivePipelineSnapshot() {
  const [restHealth, archiveWriter, reconciliation, archiveProgress] = await Promise.all([
    fetchPipelineHealth(PROXY_REST_URL),
    fetchPipelineHealth(ARCHIVE_WRITER_URL),
    fetchArchiveReconciliation(ARCHIVE_WRITER_URL),
    fetchArchiveProgress(ARCHIVE_READER_URL)
  ]);
  const theta = restHealth?.theta && typeof restHealth.theta === 'object' ? restHealth.theta : null;
  return {
    schemaVersion: 'archive_refill_pipeline_v1',
    fetchedAt: new Date().toISOString(),
    rest: {
      state: restHealth ? 'available' : 'unavailable',
      hotCache: restHealth?.hot_cache || null,
      archive: restHealth?.archive || null,
      uptimeSeconds: Number.isFinite(restHealth?.uptime_seconds) ? restHealth.uptime_seconds : null,
      theta,
      detail: restHealth ? null : 'Running REST health is unavailable.'
    },
    archiveWriter: {
      state: archiveWriter ? 'available' : (ARCHIVE_WRITER_URL ? 'unavailable' : 'not_observed'),
      health: archiveWriter,
      detail: archiveWriter ? null : (ARCHIVE_WRITER_URL ? 'Archive writer health is unavailable.' : 'Archive writer URL is not configured.')
    },
    spool: archivePipelineSpoolSnapshot(ARCHIVE_INGEST_SPOOL_PATH),
    gapfillControl: archiveGapfillControlSnapshot(ARCHIVE_GAPFILL_CONTROL_ROOT),
    coverageAudit: archiveCoverageAuditSnapshot(ARCHIVE_GAPFILL_CONTROL_ROOT),
    gapfill: {
      planner: 'planner_only',
      coverageSource: 'market_archive.coverage_segments',
      responseCacheRole: 'auxiliary_only_not_used_for_coverage',
      thetaQpsLimit: theta?.qps_limit ?? null,
      thetaConcurrencyLimit: theta?.native_concurrent_max ?? null,
      executor: 'not_observed',
      detail: 'This view observes released planner inputs only; it does not execute ThetaData gapfill or write coverage.'
    },
    archiveProgress: {
      state: archiveProgress ? 'available' : (ARCHIVE_READER_URL && ARCHIVE_RECONCILIATION_TOKEN ? 'unavailable' : 'not_observed'),
      ...archiveProgress,
      detail: archiveProgress ? null : (ARCHIVE_READER_URL ? 'ThinkCentre daily archive progress is unavailable.' : 'Archive reader URL is not configured.')
    },
    clickhouseReconciliation: {
      state: reconciliation ? 'available' : (ARCHIVE_WRITER_URL && ARCHIVE_RECONCILIATION_TOKEN ? 'unavailable' : 'not_observed'),
      facts: reconciliation,
      detail: reconciliation ? null : (ARCHIVE_RECONCILIATION_TOKEN
        ? 'ThinkCentre reconciliation facts are unavailable.'
        : 'Archive reconciliation token is not configured.')
    }
  };
}

function readStatusData() {
  try {
    if (fs.existsSync(STATUS_FILE)) return JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));
  } catch (_) {}
  return { uptime: { rest: [], ws: [], rt: [] }, latency: { rest: [], ws: [], rt: [] }, incidents: [] };
}

function writeStatusData(data) {
  try { fs.writeFileSync(STATUS_FILE, JSON.stringify(data, null, 2)); } catch (_) {}
}

// Probe REST proxy health — returns { ok, latencyMs }
async function probeRest() {
  const start = Date.now();
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), STATUS_PROBE_TIMEOUT_MS);
    const resp = await fetch(`${PROXY_REST_URL}/health`, { signal: controller.signal });
    return { ok: resp.ok, latencyMs: Date.now() - start };
  } catch (_) {
    return { ok: false, latencyMs: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

// Probe WS proxy — TCP connect to check port is open
async function probeWs() {
  const net = require('net');
  const start = Date.now();
  return new Promise(resolve => {
    const sock = new net.Socket();
    sock.setTimeout(STATUS_PROBE_TIMEOUT_MS);
    sock.once('connect', () => { sock.destroy(); resolve({ ok: true, latencyMs: Date.now() - start }); });
    sock.once('timeout', () => { sock.destroy(); resolve({ ok: false, latencyMs: Date.now() - start }); });
    sock.once('error', () => { sock.destroy(); resolve({ ok: false, latencyMs: Date.now() - start }); });
    sock.connect(PROXY_WS_PORT, PROXY_WS_HOST);
  });
}

// Shared keep-alive agents avoid repeating the RT public endpoint TLS
// handshake on each probe. The heartbeat below keeps the connection warm
// between sparse /api/status polls.
const _rtHttpsAgent = require('https').Agent ? new (require('https').Agent)({ keepAlive: true, maxSockets: 1, keepAliveMsecs: 30000 }) : undefined;
const _rtHttpAgent  = new (require('http').Agent)({ keepAlive: true, maxSockets: 1 });

// Probe the ServaRICA RT API public endpoint — returns { ok, latencyMs }
function probeRt() {
  const start = Date.now();
  const isHttps = PROXY_RT_URL.startsWith('https');
  const lib = isHttps ? require('https') : require('http');
  const agent = isHttps ? _rtHttpsAgent : _rtHttpAgent;
  return new Promise(resolve => {
    let done = false;
    const finish = ok => { if (!done) { done = true; resolve({ ok, latencyMs: Date.now() - start }); } };
    try {
      const req = lib.get(`${PROXY_RT_URL}/health`, { agent, timeout: STATUS_PROBE_TIMEOUT_MS }, res => {
        res.on('data', () => {});
        res.on('end', () => finish(res.statusCode >= 200 && res.statusCode < 300));
        res.on('error', () => finish(false));
      });
      req.on('timeout', () => { req.destroy(); finish(false); });
      req.on('error', () => finish(false));
    } catch (_) {
      finish(false);
    }
  });
}

const STATUS_CACHE_TTL_MS = Math.max(1000, Math.min(Number(process.env.STATUS_CACHE_TTL_MS) || 15000, 300000));
let statusSnapshot = null;
let statusProbeInFlight = null;

async function collectStatusSnapshot() {
    const [restProbe, wsProbe, rtProbe] = await Promise.all([probeRest(), probeWs(), probeRt()]);
    const statusData = readStatusData();

    // Ensure rt arrays exist (migration from 2-component to 3-component)
    if (!statusData.latency.rt) statusData.latency.rt = [];
    if (!statusData.uptime.rt) statusData.uptime.rt = [];

    // Append latency sample ONLY on success (avoids timeout spikes: 5000ms WS, 10000ms REST)
    const now = Date.now();
    if (restProbe.ok) statusData.latency.rest.push({ t: now, ms: restProbe.latencyMs });
    if (wsProbe.ok) statusData.latency.ws.push({ t: now, ms: wsProbe.latencyMs });
    if (rtProbe.ok) statusData.latency.rt.push({ t: now, ms: rtProbe.latencyMs });
    if (statusData.latency.rest.length > 1440) statusData.latency.rest = statusData.latency.rest.slice(-1440);
    if (statusData.latency.ws.length > 1440) statusData.latency.ws = statusData.latency.ws.slice(-1440);
    if (statusData.latency.rt.length > 1440) statusData.latency.rt = statusData.latency.rt.slice(-1440);

    // Append uptime sample (1 = up, 0 = down)
    statusData.uptime.rest.push({ t: now, up: restProbe.ok ? 1 : 0 });
    statusData.uptime.ws.push({ t: now, up: wsProbe.ok ? 1 : 0 });
    statusData.uptime.rt.push({ t: now, up: rtProbe.ok ? 1 : 0 });
    // Keep 90 days of minute samples (129600) but cap at 100k to avoid bloat
    const maxUptime = 100000;
    if (statusData.uptime.rest.length > maxUptime) statusData.uptime.rest = statusData.uptime.rest.slice(-maxUptime);
    if (statusData.uptime.ws.length > maxUptime) statusData.uptime.ws = statusData.uptime.ws.slice(-maxUptime);
    if (statusData.uptime.rt.length > maxUptime) statusData.uptime.rt = statusData.uptime.rt.slice(-maxUptime);

    writeStatusData(statusData);

    // Auto-detect outages: log incident on transition from up → down, auto-resolve on recovery
    const prevRest = statusData.uptime.rest.length >= 2 ? statusData.uptime.rest[statusData.uptime.rest.length - 2] : null;
    const prevWs = statusData.uptime.ws.length >= 2 ? statusData.uptime.ws[statusData.uptime.ws.length - 2] : null;

    if (prevRest && prevRest.up === 1 && !restProbe.ok) {
      addIncident('REST API', 'major', 'REST proxy unreachable', `Health probe failed after ${restProbe.latencyMs}ms. ServaRICA public REST endpoint affected.`);
    } else if (prevRest && prevRest.up === 0 && restProbe.ok) {
      addIncident('REST API', 'resolved', 'REST proxy recovered', `Health probe succeeded in ${restProbe.latencyMs}ms.`);
    }
    if (prevWs && prevWs.up === 1 && !wsProbe.ok) {
      addIncident('WebSocket', 'major', 'WebSocket proxy unreachable', `TCP connect to ${PROXY_WS_HOST}:${PROXY_WS_PORT} failed.`);
    } else if (prevWs && prevWs.up === 0 && wsProbe.ok) {
      addIncident('WebSocket', 'resolved', 'WebSocket proxy recovered', `TCP connect to ${PROXY_WS_HOST}:${PROXY_WS_PORT} succeeded in ${wsProbe.latencyMs}ms.`);
    }
    const prevRt = statusData.uptime.rt.length >= 2 ? statusData.uptime.rt[statusData.uptime.rt.length - 2] : null;
    if (prevRt && prevRt.up === 1 && !rtProbe.ok) {
      addIncident('RT API', 'major', 'RT API proxy unreachable', `Health probe to rt-api.leandata.uk failed after ${rtProbe.latencyMs}ms.`);
    } else if (prevRt && prevRt.up === 0 && rtProbe.ok) {
      addIncident('RT API', 'resolved', 'RT API proxy recovered', `Health probe succeeded in ${rtProbe.latencyMs}ms.`);
    }

    const restStatus = restProbe.ok ? 'operational' : 'outage';
    const wsStatus = wsProbe.ok ? 'operational' : 'outage';
    const rtStatus = rtProbe.ok ? 'operational' : 'outage';
    const allOk = restProbe.ok && wsProbe.ok && rtProbe.ok;
    const allDown = !restProbe.ok && !wsProbe.ok && !rtProbe.ok;
    const overall = allOk ? 'operational' : allDown ? 'outage' : 'degraded';

    return {
      overall,
      components: {
        rest: {
          name: 'REST API',
          route: 'api.leandata.uk · ServaRICA',
          status: restStatus,
          latencyMs: restProbe.latencyMs,
        },
        rt: {
          name: 'RT API',
          route: 'rt-api.leandata.uk · ServaRICA',
          status: rtStatus,
          latencyMs: rtProbe.latencyMs,
        },
        ws: {
          name: 'WebSocket stream',
          route: 'wss://leandata.uk/stream · ServaRICA',
          status: wsStatus,
          latencyMs: wsProbe.latencyMs,
        },
      },
      timestamp: new Date().toISOString(),
    };
}

async function getStatusSnapshot() {
  const now = Date.now();
  if (statusSnapshot && fs.existsSync(STATUS_FILE) && now - statusSnapshot.generatedAt < STATUS_CACHE_TTL_MS) {
    return statusSnapshot.payload;
  }
  if (!statusProbeInFlight) {
    statusProbeInFlight = collectStatusSnapshot()
      .then(payload => {
        statusSnapshot = { generatedAt: Date.now(), payload };
        return payload;
      })
      .finally(() => { statusProbeInFlight = null; });
  }
  return statusProbeInFlight;
}

// GET /api/status — shared snapshot avoids repeated probes and synchronous writes per page poll.
app.get('/api/status', asyncRoute(async (_req, res) => {
  try {
    res.json(await getStatusSnapshot());
  } catch (err) {
    console.error('Status probe error:', err);
    res.status(500).json({ error: 'Status probe failed' });
  }
}));

// GET /api/uptime — 90-day uptime data per component
// Returns arrays of daily aggregated uptime percentages
app.get('/api/uptime', (_req, res) => {
  try {
    const statusData = readStatusData();
    const now = Date.now();
    const ms90d = 90 * 24 * 60 * 60 * 1000;

    function aggregateDaily(samples) {
      const recent = samples.filter(s => s.t > now - ms90d);
      if (recent.length === 0) return Array.from({ length: 90 }, () => 100);

      const days = {};
      for (const s of recent) {
        const day = new Date(s.t).toISOString().slice(0, 10);
        if (!days[day]) days[day] = { up: 0, total: 0 };
        days[day].up += s.up;
        days[day].total += 1;
      }

      // Fill last 90 days, defaulting to 100% for missing days
      const result = [];
      for (let i = 89; i >= 0; i--) {
        const d = new Date(now - i * 86400000).toISOString().slice(0, 10);
        const entry = days[d];
        result.push(entry ? Math.round((entry.up / entry.total) * 10000) / 100 : 100);
      }
      return result;
    }

    res.json({
      rest: aggregateDaily(statusData.uptime.rest),
      rt: aggregateDaily(statusData.uptime.rt || []),
      ws: aggregateDaily(statusData.uptime.ws),
    });
  } catch (err) {
    console.error('Uptime data error:', err);
    res.status(500).json({ error: 'Failed to load uptime data' });
  }
});

// GET /api/latency?range=24h|7d|30d — latency time series per component
app.get('/api/latency', (req, res) => {
  try {
    const range = req.query.range || '24h';
    const statusData = readStatusData();
    const now = Date.now();

    const rangeMs = range === '7d' ? 7 * 86400000 : range === '30d' ? 30 * 86400000 : 86400000;
    const bucketMs = range === '24h' ? 3600000 : range === '7d' ? 3600000 : 3600000; // 1h buckets
    const cutoff = now - rangeMs;

    function bucketize(samples) {
      const recent = samples.filter(s => s.t > cutoff);
      if (recent.length === 0) return [];

      const buckets = {};
      for (const s of recent) {
        const key = Math.floor(s.t / bucketMs);
        if (!buckets[key]) buckets[key] = [];
        buckets[key].push(s.ms);
      }

      // Fill gaps and compute p50
      const result = [];
      const startBucket = Math.floor(cutoff / bucketMs);
      const endBucket = Math.floor(now / bucketMs);
      for (let b = startBucket; b <= endBucket; b++) {
        const vals = buckets[b];
        if (vals && vals.length > 0) {
          vals.sort((a, b) => a - b);
          result.push(vals[Math.floor(vals.length * 0.5)]);
        } else {
          result.push(null);
        }
      }
      return result;
    }

    res.json({
      range,
      rest: bucketize(statusData.latency.rest),
      rt: bucketize(statusData.latency.rt || []),
      ws: bucketize(statusData.latency.ws),
    });
  } catch (err) {
    console.error('Latency data error:', err);
    res.status(500).json({ error: 'Failed to load latency data' });
  }
});

// ── Incident system ──

function addIncident(component, severity, title, summary, duration) {
  const data = readStatusData();
  if (!data.incidents) data.incidents = [];
  data.incidents.unshift({
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    date: new Date().toISOString(),
    component,
    severity,
    title,
    summary,
    duration: duration || null,
    resolved: severity === 'resolved',
  });
  // Keep last 100 incidents
  if (data.incidents.length > 100) data.incidents = data.incidents.slice(0, 100);
  writeStatusData(data);
  return data.incidents[0];
}

// GET /api/incidents — list all recorded incidents
app.get('/api/incidents', (_req, res) => {
  try {
    const data = readStatusData();
    res.json({ incidents: data.incidents || [] });
  } catch (err) {
    console.error('Incidents read error:', err);
    res.status(500).json({ error: 'Failed to load incidents' });
  }
});

// POST /api/incidents — manually log an incident (admin/internal use)
app.post('/api/incidents', requireAdmin, (req, res) => {
  try {
    const { component, severity, title, summary, duration } = req.body || {};
    if (!component || !title) {
      return res.status(400).json({ error: 'Missing required fields: component, title' });
    }
    const incident = addIncident(
      component,
      severity || 'minor',
      title,
      summary || '',
      duration || null
    );
    res.json({ success: true, incident });
  } catch (err) {
    console.error('Incident write error:', err);
    res.status(500).json({ error: 'Failed to write incident' });
  }
});

// ── Usage proxy — forwards to cloud proxy audit/stats on localhost:8768 ──

const PROXY_LOCAL = process.env.PROXY_REST_URL
  || (IS_CLOUD_HOST ? 'http://localhost:8766' : 'http://100.82.194.120:8766');

async function proxyUsage(req, res, endpoint) {
  try {
    const principal = (await resolveMcpPrincipal(req));
    if (!principal) return res.status(401).json({ error: 'Missing or invalid Leandata bearer token.' });
    if (principal.expired) return res.status(403).json({ error: 'Leandata token expired.' });

    const params = new URLSearchParams(req.query);
    params.delete('username');
    const qs = params.toString();
    const url = `${PROXY_LOCAL}${endpoint}${qs ? '?' + qs : ''}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: principal.token }),
    });
    const data = await resp.json();
    res.status(resp.status).json(data);
  } catch (err) {
    console.error('Usage audit proxy error:', err);
    res.status(502).json({ error: 'Failed to reach proxy' });
  }
}

// GET/POST usage data — the authenticated token can retrieve only its own records.
app.all('/api/usage/audit', asyncRoute(async (req, res) => (await proxyUsage(req, res, '/v1/admin/audit'))));

app.all('/api/usage/stats', asyncRoute(async (req, res) => (await proxyUsage(req, res, '/v1/admin/stats'))));

// POST /api/survey/fmp — record FMP integration survey submission
app.post('/api/survey/fmp', (req, res) => {
  try {
    const { email, interests, tier, comments } = req.body || {};
    const surveyFile = path.join(DATA_DIR, 'survey.json');

    // Ensure DATA_DIR exists
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    const responses = readJSON(surveyFile, []);
    responses.push({
      email: email || '',
      interests: interests || [],
      tier: tier || '',
      comments: comments || '',
      timestamp: new Date().toISOString()
    });
    writeJSON(surveyFile, responses);
    res.json({ success: true, message: 'Survey response saved.' });
  } catch (err) {
    console.error('Survey write error:', err);
    res.status(500).json({ error: 'Failed to write survey response' });
  }
});

// Generic error handler to avoid stack leakage
app.use((err, _req, res, _next) => {
  if (res.headersSent) return;
  const status = typeof err?.status === 'number' ? err.status : (typeof err?.statusCode === 'number' ? err.statusCode : 500);
  res.status(status).json({
    success: false,
    message: status === 400 ? (err.message || '请求无效。') : '服务器繁忙，请稍后重试。'
  });
});

// Auto-log startup incident
addIncident('Token Portal', 'resolved', 'Service restart', `token-site server started on port ${PORT}`);

if (require.main === module) {
  commerceStore.ready().then(async () => {
    await portalStore.ready();
    app.listen(PORT, process.env.PORTAL_BIND_HOST || '0.0.0.0', () => {
      console.log(`Server is running on http://localhost:${PORT}`);
    });
    // Heartbeat: keep the RT public endpoint connection warm so periodic
    // /api/status probes can reuse it.
    setInterval(() => { probeRt().catch(() => {}); }, 25000).unref();
    // Expiry sweep: expired paid accounts fall back to permanent free.
    downgradeExpiredToFree().catch(err => {
      console.error('[EXPIRY-SWEEP] startup sweep failed:', err?.message || err);
    });
    setInterval(() => {
      downgradeExpiredToFree().catch(err => {
        console.error('[EXPIRY-SWEEP] periodic sweep failed:', err?.message || err);
      });
    }, 10 * 60 * 1000).unref();
    let recovering = false;
    const recover = async () => {
      if (recovering) return;
      recovering = true;
      try {
        await portalStore.flush({ verifyAll: true });
        await portalStore.pruneSessions();
        for (const id of await commerceStore.duePayments()) {
          try { await reconcilePayment(id); }
          catch (_) { console.error('[COMMERCE] payment reconciliation deferred'); }
        }
        for (const id of await commerceStore.dueJobs()) {
          try { await fulfillPaymentOrder(id); }
          catch (_) { console.error('[COMMERCE] fulfillment deferred'); }
        }
      } catch (_) { console.error('[COMMERCE] recovery unavailable'); }
      finally { recovering = false; }
    };
    recover();
    setInterval(recover, 15000).unref();
  }).catch(async () => {
    console.error('[PORTAL] startup rejected: database/schema/import/writer unavailable');
    process.exitCode = 1;
    await portalStore.close();
    await commerceStore.close();
  });
}

module.exports = {
  app,
  commerceStore,
  portalStore,
  fulfillPaymentOrder,
  reconcilePayment,
  TIERS,
  syncToEC2,
  computeExpiry,
  downgradeExpiredToFree,
  readJSON,
  writeJSON,
  createAccountSession,
  safePaperUserId,
  getLastTestVerificationEmail,
  clearTestVerificationEmails,
  getLastTestAccountLoginEmail,
  clearTestAccountLoginEmails,
  __clearLoginRateLimitsForTest: () => {
    accountLoginAttempts.clear();
    accountLoginCodeSendAttempts.clear();
    accountLoginChallenges.clear();
    adminLoginIpAttempts.clear();
    adminLoginGlobalAttempts = [];
  },
  PROXY_USERS_FILE,
  EC2_HOST,
  EC2_USERS_PATH,
  EC2_SSH_KEY,
  __buildSmtpMessageForTest: buildSmtpMessage,
  __resetUsageAggregatorForTest: () => usageAggregator.__resetForTest(),
  __refreshUsageAggregatorForTest: () => usageAggregator.ensureFresh(0),
  __setUsageAggregatorTestHooks: (hooks) => usageAggregator.__setTestHooks(hooks),
  STRIPE_MONTHLY_PRICES_USD_MINOR,
  getUsdToCadRate,
  peekUsdToCadRate,
  __resetFxCacheForTest: () => { fxUsdCadCache = null; }
};
