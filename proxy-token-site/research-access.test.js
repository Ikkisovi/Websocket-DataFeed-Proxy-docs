const fs = require('fs');
const path = require('path');
const os = require('os');

const TEST_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'research-gate-'));
const TEST_DATA_DIR = path.join(TEST_DIR, 'data');
const TEST_PROXY_FILE = path.join(TEST_DIR, 'proxy-users.json');
const PRIVATE_DIR = path.join(TEST_DIR, 'private-research');
fs.mkdirSync(TEST_DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(PRIVATE_DIR, 'factor-stats', 'data'), { recursive: true });
fs.writeFileSync(path.join(PRIVATE_DIR, 'factor-stats', 'data', 'index.json'), '{"factors":[]}');
const WQ_DATA_DIR = path.join(TEST_DIR, 'wq-simulation-data');
fs.mkdirSync(path.join(WQ_DATA_DIR, 'a'), { recursive: true });
fs.writeFileSync(path.join(WQ_DATA_DIR, 'index.json'), '{"alphas":[]}');
fs.writeFileSync(path.join(WQ_DATA_DIR, 'a', 'X1.json'), '{"id":"X1"}');
for (const [key, value] of Object.entries({
  DATA_DIR: TEST_DATA_DIR, PROXY_USERS_FILE: TEST_PROXY_FILE, THINKCENTRE_HOST: 'nobody@127.0.0.1', BYPASS_SYNC: 'true',
  PROXY_RT_URL: 'http://127.0.0.1:1', PROXY_REST_URL: 'http://127.0.0.1:1', PROXY_WS_HOST: '127.0.0.1', PROXY_WS_PORT: '1',
  ACCESS_LOG_DIR: path.join(TEST_DIR, 'access'), EMAIL_VERIFY_SECRET: 'test-secret', EMAIL_TEST_MODE: 'memory',
  RESEARCH_PRIVATE_DIR: PRIVATE_DIR, USD_CAD_RATE_OVERRIDE: '1.2', WQ_SIMULATION_DATA_DIR: WQ_DATA_DIR,
})) process.env[key] = value;
fs.mkdirSync(process.env.ACCESS_LOG_DIR, { recursive: true });

const request = require('supertest');
const { app, TIERS, computeExpiry, getLastTestAccountLoginEmail, clearTestAccountLoginEmails } = require('./server');
const researchAccess = require('./commerce/research-access.cjs');

const USERS_FILE = path.join(TEST_DATA_DIR, 'users.json');
let sequence = 0;

function seed(tier, { expiry } = {}) {
  const userId = `research-${tier}`;
  const def = TIERS[tier];
  fs.writeFileSync(USERS_FILE, JSON.stringify([{
    username: userId, phone: '6045550199', role: def.role, tier, email: `${userId}@example.com`, permissions: def.permissions,
  }]));
  fs.writeFileSync(TEST_PROXY_FILE, JSON.stringify({ users: [{
    token: `${userId}-token-1234567890`, user_id: userId, role: def.role,
    expires_at: expiry === undefined ? (tier === 'free' ? null : computeExpiry(def)) : expiry, email: `${userId}@example.com`, permissions: def.permissions,
  }] }));
  return { user_id: userId, phone: '6045550199', token: `${userId}-token-1234567890`, email: `${userId}@example.com` };
}
async function cookieFor(account) {
  sequence += 1;
  const res = await request(app).post('/api/account/login').set('x-forwarded-for', `203.0.113.${sequence}`)
    .send({ credential: { user_id: account.user_id, phone: account.phone, token: account.token }, email: account.email });
  expect(res.statusCode).toBe(200);
  return res.headers['set-cookie'][0].split(';')[0];
}

describe('research access roles', () => {
  it('admits Basic and above and keeps free, expired and unknown roles out', () => {
    for (const role of ['basic', 'value', 'standard', 'premium', 'Premium', 'unrestricted']) expect(researchAccess.evaluate(role).allowed).toBe(true);
    for (const role of ['free', '', null, undefined, 'china', 'nonsense']) expect(researchAccess.evaluate(role).allowed).toBe(false);
  });
  it('requires Standard or above, never trial, for the WorldQuant simulation pages', () => {
    for (const role of ['standard', 'premium', 'test', 'unrestricted']) expect(researchAccess.evaluate(role, {}, '/reports/wq-simulation/data/index.json').allowed).toBe(true);
    for (const role of ['basic', 'value', 'trial', 'free', 'china']) expect(researchAccess.evaluate(role, {}, '/reports/wq-simulation/').allowed).toBe(false);
    expect(researchAccess.evaluate('basic', {}, '/reports/wq-simulationx/').allowed).toBe(true);
    expect(researchAccess.requiredPlan('/reports/wq-simulation')).toBe('standard');
    expect(researchAccess.requiredPlan('/reports/factor-stats/')).toBe('basic');
    expect(researchAccess.evaluate('standard', { RESEARCH_ALLOWED_ROLES: 'premium' }, '/reports/wq-simulation/').allowed).toBe(false);
  });
  it('lets operators narrow the list without a code change', () => {
    expect(researchAccess.evaluate('basic', { RESEARCH_ALLOWED_ROLES: 'premium' }).allowed).toBe(false);
  });
});

describe('gated research pages', () => {
  it('keeps the reports landing and its bundles public, without the article text', async () => {
    expect((await request(app).get('/reports/')).statusCode).toBe(200);
    const bundle = await request(app).get('/assets/reports-page.js');
    expect(bundle.statusCode).toBe(200);
    expect(bundle.text).not.toContain('A_rank5_5d');
    expect((await request(app).get('/reports/locked.html')).statusCode).toBe(200);
  });

  it('answers anonymous visitors with 401, a locked page for browsers and JSON for data', async () => {
    const page = await request(app).get('/reports/factor-stats/').set('Accept', 'text/html');
    expect(page.statusCode).toBe(401);
    expect(page.headers['x-research-access']).toBe('anonymous');
    expect(page.text).toContain('id="actions"');
    expect(page.text).not.toContain('factor-stats.js');
    for (const url of ['/reports/factor-stats/data/index.json', '/reports/brain-stock-ranking/article.js',
      '/reports/brain-stock-ranking/same-basis-metrics.csv', '/reports/brain-stock-ranking/analysis.json', '/reports/brain-stock-ranking/']) {
      const res = await request(app).get(url).set('Accept', url.endsWith('/') ? 'text/html' : '*/*');
      expect(res.statusCode).toBe(401);
      expect(res.text).not.toContain('A_rank5_5d');
    }
    const api = await request(app).get('/api/research/access');
    expect(api.body).toEqual({ state: 'anonymous', allowed: false, plan: null, required: 'basic' });
  });

  it('answers a free account with 403 and tells the page which plan it holds', async () => {
    const cookie = await cookieFor(seed('free'));
    for (const url of ['/reports/factor-stats/data/index.json', '/reports/brain-stock-ranking/article.js']) {
      const res = await request(app).get(url).set('Cookie', cookie);
      expect(res.statusCode).toBe(403);
      expect(res.headers['x-research-access']).toBe('insufficient');
    }
    const api = await request(app).get('/api/research/access').set('Cookie', cookie);
    expect(api.body).toEqual({ state: 'insufficient', allowed: false, plan: 'free', required: 'basic' });
  });

  it('answers an expired Basic account like a free one', async () => {
    const cookie = await cookieFor(seed('basic', { expiry: '2020-01-01T00:00:00.000Z' }));
    const res = await request(app).get('/reports/factor-stats/data/index.json').set('Cookie', cookie);
    expect(res.statusCode).toBe(403);
  });

  for (const tier of ['basic', 'standard', 'premium']) {
    it(`serves ${tier} accounts the pages, the article bundle and the statistics, never cached`, async () => {
      const cookie = await cookieFor(seed(tier));
      const page = await request(app).get('/reports/factor-stats/').set('Cookie', cookie).set('Accept', 'text/html');
      expect(page.statusCode).toBe(200);
      expect(page.text).toContain('factor-stats.js');
      const data = await request(app).get('/reports/factor-stats/data/index.json').set('Cookie', cookie);
      expect(data.statusCode).toBe(200);
      expect(data.headers['cache-control']).toBe('private, no-store');
      expect(data.body).toEqual({ factors: [] });
      const article = await request(app).get('/reports/brain-stock-ranking/article.js').set('Cookie', cookie);
      expect(article.statusCode).toBe(200);
      expect(article.text).toContain('A_rank5_5d');
      expect((await request(app).get('/api/research/access').set('Cookie', cookie)).body.allowed).toBe(true);
    });
  }

  it('locks the WorldQuant simulation page and data for Basic and Value accounts', async () => {
    for (const tier of ['basic', 'value']) {
      const cookie = await cookieFor(seed(tier));
      const page = await request(app).get('/reports/wq-simulation/').set('Cookie', cookie).set('Accept', 'text/html');
      expect(page.statusCode).toBe(403);
      expect(page.headers['x-research-required-plan']).toBe('standard');
      expect(page.text).not.toContain('wq-simulation.js');
      for (const url of ['/reports/wq-simulation/data/index.json', '/reports/wq-simulation/data/a/X1.json', '/reports/wq-simulation/wq-simulation.js']) {
        expect((await request(app).get(url).set('Cookie', cookie)).statusCode).toBe(403);
      }
      expect((await request(app).get('/api/research/access?path=%2Freports%2Fwq-simulation%2F').set('Cookie', cookie)).body)
        .toEqual({ state: 'insufficient', allowed: false, plan: tier, required: 'standard' });
      expect((await request(app).get('/reports/factor-stats/').set('Cookie', cookie)).statusCode).toBe(200);
    }
  });

  it('answers anonymous visitors to the WorldQuant simulation page with 401', async () => {
    const res = await request(app).get('/reports/wq-simulation/data/index.json');
    expect(res.statusCode).toBe(401);
    expect(res.text).not.toContain('alphas');
  });

  for (const tier of ['standard', 'premium']) {
    it(`serves ${tier} accounts the WorldQuant simulation page and data, never cached`, async () => {
      const cookie = await cookieFor(seed(tier));
      const page = await request(app).get('/reports/wq-simulation/').set('Cookie', cookie).set('Accept', 'text/html');
      expect(page.statusCode).toBe(200);
      expect(page.text).toContain('wq-simulation.js');
      const data = await request(app).get('/reports/wq-simulation/data/index.json').set('Cookie', cookie);
      expect(data.statusCode).toBe(200);
      expect(data.headers['cache-control']).toBe('private, no-store');
      expect(data.body).toEqual({ alphas: [] });
      expect((await request(app).get('/reports/wq-simulation/data/a/X1.json').set('Cookie', cookie)).body).toEqual({ id: 'X1' });
      expect((await request(app).get('/reports/wq-simulation/data/..%2f..%2fproxy-users.json').set('Cookie', cookie)).statusCode).not.toBe(200);
      expect((await request(app).get('/api/research/access?path=/reports/wq-simulation/').set('Cookie', cookie)).body.allowed).toBe(true);
    });
  }

  it('does not serve files outside the private statistics directory', async () => {
    const cookie = await cookieFor(seed('basic'));
    const res = await request(app).get('/reports/factor-stats/data/..%2f..%2f..%2fproxy-users.json').set('Cookie', cookie);
    expect([400, 403, 404]).toContain(res.statusCode);
  });

  it('admits an unrestricted account without changing its stored role', async () => {
    const account = seed('premium');
    const users = JSON.parse(fs.readFileSync(USERS_FILE));
    const registry = JSON.parse(fs.readFileSync(TEST_PROXY_FILE));
    users[0].role = 'unrestricted';
    registry.users[0].role = 'unrestricted';
    fs.writeFileSync(USERS_FILE, JSON.stringify(users));
    fs.writeFileSync(TEST_PROXY_FILE, JSON.stringify(registry));
    const cookie = await cookieFor(account);
    expect((await request(app).get('/api/research/access').set('Cookie', cookie)).body)
      .toEqual({ state: 'ok', allowed: true, plan: 'unrestricted', required: 'basic' });
    for (const url of ['/reports/brain-stock-ranking/', '/reports/brain-stock-ranking/article.js',
      '/reports/factor-stats/', '/reports/factor-stats/data/index.json']) {
      expect((await request(app).get(url).set('Cookie', cookie)).statusCode).toBe(200);
    }
    expect(JSON.parse(fs.readFileSync(TEST_PROXY_FILE)).users[0].role).toBe('unrestricted');
  });
});


describe('email and phone account login', () => {
  it('logs in without a username or API token, binds the code to the account and consumes it once', async () => {
    const account = seed('basic');
    const credential = { email: account.email.toUpperCase(), phone: account.phone };
    clearTestAccountLoginEmails();
    const sent = await request(app).post('/api/account/login-code')
      .set('x-forwarded-for', '192.0.2.81').send({ credential });
    expect(sent.statusCode).toBe(202);
    const code = getLastTestAccountLoginEmail().code;
    const proof = { ...credential, challenge_id: sent.body.challenge_id, code };
    const wrongPhone = await request(app).post('/api/account/login')
      .set('x-forwarded-for', '192.0.2.82').send({ credential: { ...proof, phone: '00000' } });
    expect(wrongPhone.statusCode).toBe(401);
    const login = await request(app).post('/api/account/login')
      .set('x-forwarded-for', '192.0.2.83').send({ credential: proof });
    expect(login.statusCode).toBe(200);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    expect((await request(app).get('/reports/brain-stock-ranking/').set('Cookie', cookie)).statusCode).toBe(200);
    expect((await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.84')
      .send({ credential: proof })).statusCode).toBe(400);
  });
  it('does not reveal missing or ambiguous email and phone matches or send mail to them', async () => {
    const account = seed('free');
    const users = JSON.parse(fs.readFileSync(USERS_FILE));
    users.push({ ...users[0], username: 'duplicate-email' });
    fs.writeFileSync(USERS_FILE, JSON.stringify(users));
    clearTestAccountLoginEmails();
    for (const email of [account.email, 'unknown@example.com']) {
      const sent = await request(app).post('/api/account/login-code')
        .set('x-forwarded-for', '192.0.2.85').send({ credential: { email, phone: account.phone } });
      expect(sent.statusCode).toBe(202);
      expect(sent.body.message).toBe('验证码已发送到绑定邮箱。');
      expect(getLastTestAccountLoginEmail()).toBeNull();
    }
  });
});


describe('first email binding', () => {
  it('does not accept a first email from a phone-only caller; binding needs a token session', async () => {
    clearTestAccountLoginEmails();
    const account = seed('value');
    const users = JSON.parse(fs.readFileSync(USERS_FILE));
    const registry = JSON.parse(fs.readFileSync(TEST_PROXY_FILE));
    delete users[0].email; delete registry.users[0].email;
    fs.writeFileSync(USERS_FILE, JSON.stringify(users));
    fs.writeFileSync(TEST_PROXY_FILE, JSON.stringify(registry));
    const credential = { phone: account.phone, email: 'first-email@example.com' };
    const sent = await request(app).post('/api/account/login-code')
      .set('x-forwarded-for', '192.0.2.90').send({ credential });
    expect(sent.statusCode).toBe(202);
    expect(getLastTestAccountLoginEmail()).toBeNull();
    const login = await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.92')
      .send({ credential: { ...credential, code: '000000', challenge_id: sent.body.challenge_id } });
    expect(login.statusCode).not.toBe(200);
    expect(login.headers['set-cookie']).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(USERS_FILE))[0].email).toBeUndefined();
    expect(JSON.parse(fs.readFileSync(TEST_PROXY_FILE)).users[0].email).toBeUndefined();
  });
});


describe('research static URL normalization', () => {
  it('gates encoded and normalized article paths before static serving', async () => {
    for (const path of ['/reports/%62rain-stock-ranking/article.js', '/%72eports/brain-stock-ranking/index.html',
      '/reports%2fbrain-stock-ranking%2farticle.js', '/reports//brain-stock-ranking/article.js']) {
      const res = await request(app).get(path);
      expect(res.statusCode).toBe(401);
      expect(res.headers['cache-control']).toContain('no-store');
    }
  });
});

describe('email and phone verification sign-in modes', () => {
  it('disambiguates a shared email with an optional account name while keeping OTP account-bound', async () => {
    const account = seed('premium');
    account.user_id = 'shared-mailbox-selected';
    const rows = JSON.parse(fs.readFileSync(USERS_FILE));
    rows[0].username = account.user_id;
    delete rows[0].phone;
    rows.push({ ...rows[0], username: 'another-account' });
    const registry = JSON.parse(fs.readFileSync(TEST_PROXY_FILE));
    registry.users[0].user_id = account.user_id;
    registry.users.push({ ...registry.users[0], user_id: 'another-account', token: 'another-account-secret-token' });
    const unchanged = JSON.stringify(rows);
    fs.writeFileSync(USERS_FILE, unchanged);
    fs.writeFileSync(TEST_PROXY_FILE, JSON.stringify(registry));
    clearTestAccountLoginEmails();
    for (const username of ['', 'not-this-account']) {
      const sent = await request(app).post('/api/account/login-code').set('x-forwarded-for', '192.0.2.110')
        .send({ credential: { email: account.email, username } });
      expect(sent.statusCode).toBe(202);
      expect(getLastTestAccountLoginEmail()).toBeNull();
    }
    const credential = { email: account.email, username: account.user_id };
    const sent = await request(app).post('/api/account/login-code').set('x-forwarded-for', '192.0.2.111')
      .send({ credential });
    expect(sent.statusCode).toBe(202);
    expect(getLastTestAccountLoginEmail().email).toBe(account.email);
    const proof = { ...credential, challenge_id: sent.body.challenge_id, code: getLastTestAccountLoginEmail().code };
    const wrongAccount = await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.112')
      .send({ credential: { ...proof, username: 'another-account' } });
    expect(wrongAccount.statusCode).toBe(400);
    expect(wrongAccount.headers['set-cookie']).toBeUndefined();
    const login = await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.113')
      .send({ credential: proof });
    expect(login.statusCode).toBe(200);
    expect(login.body.account.user_id).toBe(account.user_id);
    expect(fs.readFileSync(USERS_FILE, 'utf8')).toBe(unchanged);
  });
  it('signs in an existing email-only identity with duplicate rows without rewriting them', async () => {
    const account = seed('premium');
    const rows = JSON.parse(fs.readFileSync(USERS_FILE));
    delete rows[0].phone;
    rows.push({ ...rows[0] });
    const unchanged = JSON.stringify(rows);
    fs.writeFileSync(USERS_FILE, unchanged);
    const sent = await request(app).post('/api/account/login-code').set('x-forwarded-for', '192.0.2.101')
      .send({ credential: { email: account.email } });
    expect(sent.statusCode).toBe(202);
    const code = getLastTestAccountLoginEmail().code;
    const login = await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.102')
      .send({ credential: { email: account.email, challenge_id: sent.body.challenge_id, code } });
    expect(login.statusCode).toBe(200);
    expect(fs.readFileSync(USERS_FILE, 'utf8')).toBe(unchanged);
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    expect((await request(app).get('/reports/factor-stats/').set('Cookie', cookie)).statusCode).toBe(200);
  });
  it('uses a phone as the identifier while still requiring the saved email code', async () => {
    const account = seed('standard');
    const sent = await request(app).post('/api/account/login-code').set('x-forwarded-for', '192.0.2.103')
      .send({ credential: { phone: account.phone } });
    expect(sent.statusCode).toBe(202);
    expect(getLastTestAccountLoginEmail().email).toBe(account.email);
    const code = getLastTestAccountLoginEmail().code;
    const noCode = await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.104')
      .send({ credential: { phone: account.phone } });
    expect(noCode.statusCode).toBe(400);
    expect(noCode.headers['set-cookie']).toBeUndefined();
    const login = await request(app).post('/api/account/login').set('x-forwarded-for', '192.0.2.105')
      .send({ credential: { phone: account.phone, challenge_id: sent.body.challenge_id, code } });
    expect(login.statusCode).toBe(200);
  });
  it('does not collapse conflicting identities sharing one account ID', async () => {
    const account = seed('value');
    const rows = JSON.parse(fs.readFileSync(USERS_FILE));
    rows.push({ ...rows[0], email: 'conflict@example.com' });
    fs.writeFileSync(USERS_FILE, JSON.stringify(rows));
    clearTestAccountLoginEmails();
    const sent = await request(app).post('/api/account/login-code').set('x-forwarded-for', '192.0.2.106')
      .send({ credential: { email: account.email } });
    expect(sent.statusCode).toBe(202);
    expect(getLastTestAccountLoginEmail()).toBeNull();
  });
});
