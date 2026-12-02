#!/usr/bin/env node
// Tests for the account page's sign-in logic: node --test tools/test-akun.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const site = join(dirname(fileURLToPath(import.meta.url)), '..');
const { createAuth, classify, validEmail, validCode, cleanCode, cleanEmail, parseAuthHash } = await import(join(site, 'akun/auth.js'));
const { STRINGS } = await import(join(site, 'akun/i18n.js'));
const { parseTheme, isDark, toggled, initialOf } = await import(join(site, 'akun/theme.js'));
const {
  createProClient,
  formatPaymentMethod,
  getOrderPlanLabel,
  isProActive,
  isTrustedMidtransUrl,
  prorateAddonSeatIdr,
  recommendTeamBundle,
  priceTeamSelection,
  summarizeSupervisorData,
} = await import(join(site, 'akun/pro.js'));

const reply = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const spy = (impl) => { const calls = []; const f = async (u, o) => { calls.push({ u, o, body: JSON.parse(o.body) }); return impl(u, o); }; f.calls = calls; return f; };
const mk = (f) => createAuth({ url: 'https://x.supabase.co/', key: 'sb_publishable_test', fetch: f });

test('email and code validation', () => {
  assert.ok(validEmail(' Nama@Contoh.ID '));
  for (const bad of ['', 'a', 'a@b', 'a b@c.id', '@c.id', 'a@.id']) assert.ok(!validEmail(bad), bad);
  assert.equal(cleanEmail(' A@B.ID '), 'a@b.id');
  assert.ok(validCode('48291537') && validCode('482 915') && validCode('1234567890'));
  for (const bad of ['', '12345', 'abc12345', '12345678901']) assert.ok(!validCode(bad), bad);
  assert.equal(cleanCode(' 4829 1537 '), '48291537');
});

test('classify maps Supabase errors to stable keys', () => {
  assert.equal(classify(429, {}), 'rate');
  assert.equal(classify(400, { error_code: 'over_email_send_rate_limit' }), 'rate');
  assert.equal(classify(422, { error_code: 'otp_disabled' }), 'noAccount');
  assert.equal(classify(403, { error_code: 'otp_expired' }), 'badCode');
  assert.equal(classify(422, { error_code: 'validation_failed' }), 'badInput');
  assert.equal(classify(500, { error_code: 'unexpected_failure' }), 'server');
  assert.equal(classify(418, {}), 'other');
});

test('requestCode posts to /otp with the key, lowercased email and create_user', async () => {
  const f = spy(reply(200, {}));
  const r = await mk(f).requestCode(' Nama@Contoh.ID ', { signup: true });
  assert.deepEqual(r, { ok: true });
  const c = f.calls[0];
  assert.equal(c.u, 'https://x.supabase.co/auth/v1/otp');
  assert.equal(c.o.method, 'POST');
  assert.equal(c.o.headers.apikey, 'sb_publishable_test');
  assert.equal(c.o.headers.Authorization, undefined);
  assert.deepEqual(c.body, { email: 'nama@contoh.id', create_user: true });
});

test('sign-in with an unknown address looks like success; sign-up does not hide it', async () => {
  const unknown = reply(422, { error_code: 'otp_disabled' });
  assert.deepEqual(await mk(spy(unknown)).requestCode('a@b.id', { signup: false }), { ok: true, neutral: true });
  const f = spy(reply(200, {}));
  await mk(f).requestCode('a@b.id', { signup: false });
  assert.equal(f.calls[0].body.create_user, false);
});

test('requestCode reports rate limits, server failures and network errors', async () => {
  assert.deepEqual(await mk(reply(429, { error_code: 'over_email_send_rate_limit' })).requestCode('a@b.id', { signup: true }), { ok: false, error: 'rate' });
  assert.deepEqual(await mk(reply(500, { error_code: 'unexpected_failure' })).requestCode('a@b.id', { signup: true }), { ok: false, error: 'server' });
  const down = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual(await mk(down).requestCode('a@b.id', { signup: true }), { ok: false, error: 'network' });
});

test('verifyCode posts type=email and returns the session', async () => {
  const nowMs = 1_796_126_400_000;
  const f = spy(reply(200, { access_token: 'tok', refresh_token: 'ref-1', expires_in: 3600, user: { email: 'a@b.id' } }));
  const auth = createAuth({ url: 'https://x.supabase.co/', key: 'sb_publishable_test', fetch: f, now: () => nowMs });
  const r = await auth.verifyCode('A@B.id', ' 4829 1537 ');
  assert.deepEqual(r, {
    ok: true,
    session: {
      token: 'tok',
      access_token: 'tok',
      refresh_token: 'ref-1',
      expires_at: 1_796_126_400 + 3600,
      email: 'a@b.id',
    },
  });
  assert.equal(f.calls[0].u, 'https://x.supabase.co/auth/v1/verify');
  assert.deepEqual(f.calls[0].body, { type: 'email', email: 'a@b.id', token: '48291537' });
});

test('verifyCode rejects wrong or expired codes and empty sessions', async () => {
  assert.deepEqual(await mk(reply(403, { error_code: 'otp_expired' })).verifyCode('a@b.id', '12345678'), { ok: false, error: 'badCode' });
  assert.deepEqual(await mk(reply(200, {})).verifyCode('a@b.id', '12345678'), { ok: false, error: 'other' });
});

test('signOut sends the bearer token and never throws', async () => {
  const f = spy(reply(204, {}));
  assert.deepEqual(await mk(f).signOut('tok'), { ok: true });
  assert.equal(f.calls[0].o.headers.Authorization, 'Bearer tok');
  assert.deepEqual(await mk(async () => { throw new Error('x'); }).signOut('tok'), { ok: true });
});

test('every UI string exists in Indonesian and English with matching placeholders', () => {
  const ph = (s) => (s.match(/\{\w+\}/g) ?? []).sort().join();
  assert.deepEqual(Object.keys(STRINGS.id).sort(), Object.keys(STRINGS.en).sort());
  for (const k of Object.keys(STRINGS.id)) assert.equal(ph(STRINGS.id[k]), ph(STRINGS.en[k]), k);
});

test('the page cannot reach anything but Supabase and ships no inline code', () => {
  const html = readFileSync(join(site, 'akun/index.html'), 'utf8');
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src https:\/\/wxfvupvzxiudmmeyjxqw\.supabase\.co(;|$)/);
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /form-action 'none'/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/);
  assert.doesNotMatch(html, /\sstyle=/);
  const cfg = readFileSync(join(site, 'akun/config.js'), 'utf8');
  assert.doesNotMatch(cfg, /sb_secret|service_role/);
});

test('every text key used by the page exists', () => {
  const src = readFileSync(join(site, 'akun/akun.js'), 'utf8') + readFileSync(join(site, 'akun/index.html'), 'utf8');
  const used = new Set([...src.matchAll(/\bt\('([\w.]+)'/g), ...src.matchAll(/data-t="([\w.]+)"/g), ...src.matchAll(/data-t-label="([\w.]+)"/g), ...src.matchAll(/`err\.\$\{/g)].map((m) => m[1]).filter(Boolean));
  for (const k of used) assert.ok(k in STRINGS.id, k);
  for (const e of ['rate', 'badCode', 'badInput', 'server', 'network', 'link', 'other']) assert.ok(`err.${e}` in STRINGS.id, e);
});

test('parseAuthHash reads the session or the error that Supabase puts in the URL', () => {
  assert.deepEqual(
    parseAuthHash('#access_token=abc&refresh_token=r&expires_in=3600&token_type=bearer&type=signup', 1_700_000_000_000),
    { token: 'abc', access_token: 'abc', refresh_token: 'r', expires_at: 1_700_003_600 },
  );
  assert.deepEqual(
    parseAuthHash('#access_token=abc&refresh_token=r2&expires_at=1800000000&token_type=bearer'),
    { token: 'abc', access_token: 'abc', refresh_token: 'r2', expires_at: 1_800_000_000 },
  );
  assert.deepEqual(parseAuthHash('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'), { error: 'link' });
  assert.deepEqual(parseAuthHash('#error=server_error'), { error: 'other' });
  for (const none of ['', '#', '#section', null, undefined]) assert.equal(parseAuthHash(none), null, String(none));
});

test('getUser sends a GET with the bearer token and returns the email', async () => {
  const f = async (u, o) => { f.last = { u, o }; return { ok: true, status: 200, json: async () => ({ email: 'A@B.id', id: 'x' }) }; };
  assert.deepEqual(await mk(f).getUser('tok'), { ok: true, user: { email: 'a@b.id', id: 'x', createdAt: null, lastSignInAt: null, providers: [] } });
  assert.equal(f.last.u, 'https://x.supabase.co/auth/v1/user');
  assert.equal(f.last.o.method, 'GET');
  assert.equal(f.last.o.headers.Authorization, 'Bearer tok');
  assert.deepEqual(await mk(reply(401, { error_code: 'bad_jwt' })).getUser('tok'), { ok: false, error: 'badCode' });
  assert.deepEqual(await mk(reply(200, {})).getUser('tok'), { ok: false, error: 'other' });
  assert.deepEqual(await mk(async () => { throw new Error('x'); }).getUser('tok'), { ok: false, error: 'network' });
});

test('getUser returns the profile fields the page shows', async () => {
  const body = { id: 'u-1', email: 'A@B.id', created_at: '2026-11-24T01:00:00Z', last_sign_in_at: '2026-11-24T02:00:00Z', app_metadata: { provider: 'email', providers: ['email', 'google'] } };
  assert.deepEqual(await mk(reply(200, body)).getUser('tok'), { ok: true, user: { email: 'a@b.id', id: 'u-1', createdAt: '2026-11-24T01:00:00Z', lastSignInAt: '2026-11-24T02:00:00Z', providers: ['email', 'google'] } });
  const single = { ...body, app_metadata: { provider: 'email' } };
  assert.deepEqual((await mk(reply(200, single)).getUser('tok')).user.providers, ['email']);
});

test('theme: null follows the system, an explicit choice wins, the switch flips what is shown', () => {
  assert.equal(parseTheme('dark'), 'dark');
  assert.equal(parseTheme('light'), 'light');
  for (const bad of [null, undefined, '', 'auto', 'DARK']) assert.equal(parseTheme(bad), null, String(bad));
  assert.equal(isDark(null, true), true);
  assert.equal(isDark(null, false), false);
  assert.equal(isDark('light', true), false);
  assert.equal(isDark('dark', false), true);
  assert.equal(toggled(null, true), 'light');
  assert.equal(toggled(null, false), 'dark');
  assert.equal(toggled('dark', false), 'light');
  assert.equal(toggled('light', true), 'dark');
});

test('avatar letter comes from the email', () => {
  assert.equal(initialOf('rina@contoh.id'), 'R');
  assert.equal(initialOf('  sari@x.id'), 'S');
  assert.equal(initialOf(''), '?');
  assert.equal(initialOf(null), '?');
});

test('the menu keeps paket.html link and keeps the page free of inline code', () => {
  const js = readFileSync(join(site, 'akun/akun.js'), 'utf8');
  assert.match(js, /href: '\.\.\/paket\.html'/);
  assert.doesNotMatch(js, /play\.google|market:\/\//i);
  const html = readFileSync(join(site, 'akun/index.html'), 'utf8');
  assert.match(html, /id="acct-btn"[^>]*data-t-label="menu\.account"/);
  assert.doesNotMatch(html, /\sstyle=/);
});

test('pro client reads entitlement and validates trusted Midtrans redirect URLs', async () => {
  assert.equal(isProActive('2027-06-01T00:00:00Z', new Date('2026-11-27T00:00:00Z')), true);
  assert.equal(isProActive('2026-01-01T00:00:00Z', new Date('2026-11-27T00:00:00Z')), false);
  assert.equal(isProActive(null), false);

  assert.equal(isTrustedMidtransUrl('https://app.sandbox.midtrans.com/snap/v4/redirection/abc'), true);
  assert.equal(isTrustedMidtransUrl('https://app.midtrans.com/snap/v4/redirection/abc'), true);
  assert.equal(isTrustedMidtransUrl('https://evil.example.com/snap'), false);
  assert.equal(isTrustedMidtransUrl('javascript:alert(1)'), false);

  const entClient = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: reply(200, [{ pro_until: '2027-06-01T00:00:00Z' }]),
  });
  assert.deepEqual(await entClient.getEntitlement('tok'), { ok: true, proUntil: '2027-06-01T00:00:00Z' });

  const f = spy(reply(200, { order_id: 'RANCOB-1', redirect_url: 'https://app.sandbox.midtrans.com/snap/v4/redirection/xyz', sandbox: true }));
  const pro = createProClient({ url: 'https://x.supabase.co/', key: 'sb_publishable_test', fetch: f });
  assert.deepEqual(await pro.startWebOrder('tok', 'pro_year'), {
    ok: true,
    orderId: 'RANCOB-1',
    redirectUrl: 'https://app.sandbox.midtrans.com/snap/v4/redirection/xyz',
    sandbox: true,
  });
  assert.equal(f.calls[0].u, 'https://x.supabase.co/functions/v1/create-web-checkout');
  assert.deepEqual(f.calls[0].body, { plan_id: 'pro_year' });

  const badRedirect = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: reply(200, { order_id: 'RANCOB-2', redirect_url: 'https://evil.example.com/' }),
  });
  assert.deepEqual(await badRedirect.startWebOrder('tok', 'pro_semester'), { ok: false, error: 'other' });
  assert.deepEqual(await pro.startWebOrder('tok', 'unknown'), { ok: false, error: 'badInput' });

  const syncSpy = spy(reply(200, {
    completed: 1,
    pro_until: '2027-11-27T00:00:00Z',
    needs_review_orders: [{ order_id: 'RANCOB-REV-1', amount_idr: 44622 }],
  }));
  const syncClient = createProClient({ url: 'https://x.supabase.co/', key: 'sb_publishable_test', fetch: syncSpy });
  assert.deepEqual(await syncClient.syncOrders('tok'), {
    ok: true,
    completed: 1,
    proUntil: '2027-11-27T00:00:00Z',
    needsReviewOrders: [{ order_id: 'RANCOB-REV-1', amount_idr: 44622 }],
  });
  assert.deepEqual(syncSpy.calls[0].body, { action: 'sync' });
});

test('team bundle calculator, checkout options, seat RPC, and supervisor dashboard gating', async () => {
  // Minimum team = 3 seats (Tim 3)
  const t3 = recommendTeamBundle(3, 'year');
  assert.equal(t3.planId, 'team_3_year');
  assert.equal(t3.totalSeats, 3);
  assert.equal(t3.totalIdr, 349000);
  assert.equal(t3.savedIdr, 149000 * 3 - 349000);

  // 6 seats = Tim 6 (1 Supervisor + 5 PIC)
  const t6 = recommendTeamBundle(6, 'year');
  assert.equal(t6.planId, 'team_6_year');
  assert.equal(t6.totalSeats, 6);
  assert.equal(t6.totalIdr, 599000);
  assert.equal(t6.savePct, 33);

  // 14 seats = Tim 12 + 2 extra seats
  const t14 = recommendTeamBundle(14, 'year');
  assert.equal(t14.planId, 'team_12_year');
  assert.equal(t14.extraSeats, 2);
  assert.equal(t14.totalSeats, 14);
  assert.equal(t14.totalIdr, 999000 + 2 * 89000);

  // Semester pricing
  const t6Sem = priceTeamSelection('team_6', 1, 'semester');
  assert.equal(t6Sem.planId, 'team_6_semester');
  assert.equal(t6Sem.totalIdr, 369000 + 55000);

  // Team checkout payload passes extra_seats & team_name cleanly
  const f = spy(reply(200, { order_id: 'RANCOB-T1', redirect_url: 'https://app.sandbox.midtrans.com/snap/v4/redirection/t1', sandbox: true }));
  const client = createProClient({ url: 'https://x.supabase.co/', key: 'sb_publishable_test', fetch: f });
  const order = await client.startWebOrder('tok', 'team_6_year', { extraSeats: 2, teamName: 'Lab Padi' });
  assert.equal(order.ok, true);
  assert.deepEqual(f.calls[0].body, { plan_id: 'team_6_year', extra_seats: 2, team_name: 'Lab Padi' });

  // Team manage RPC error mapping (seat limit)
  const fullClient = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: reply(400, { message: 'Team seat limit reached' }),
  });
  assert.deepEqual(await fullClient.teamManage('tok', 'assign', { email: 'a@b.id' }), { ok: false, error: 'seatLimit' });

  // Supervisor dashboard strictly gated when not subscribed
  const gateClient = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: reply(200, { enabled: false }),
  });
  assert.deepEqual(await gateClient.getSupervisorDashboard('tok'), { ok: true, data: { enabled: false } });

  // Supervisor summary groups multi-PIC trials accurately
  const sum = summarizeSupervisorData(
    [
      { id: '1', owner_id: 'u2', owner_email: 'rina@lab.id', pic_name: 'Rina', progress_pct: 80, archived: false },
      { id: '2', owner_id: 'u2', owner_email: 'rina@lab.id', pic_name: 'Rina', progress_pct: 100, archived: false },
      { id: '3', owner_id: 'u3', owner_email: 'budi@lab.id', pic_name: 'Budi', progress_pct: 60, archived: false },
      { id: '4', owner_id: 'u3', owner_email: 'budi@lab.id', pic_name: 'Budi', progress_pct: 100, archived: true },
    ],
    [
      { user_id: 'u1', email: 'spv@lab.id', display_name: 'Supervisor', role: 'supervisor', status: 'active' },
      { user_id: 'u2', email: 'rina@lab.id', display_name: 'Rina', role: 'pic', status: 'active' },
      { user_id: 'u3', email: 'budi@lab.id', display_name: 'Budi', role: 'pic', status: 'active' },
    ],
  );
  assert.equal(sum.activeCount, 3);
  assert.equal(sum.completedCount, 1);
  assert.equal(sum.archivedCount, 1);
  assert.equal(sum.avgProgress, 80);
  assert.equal(sum.activePics, 3);
  assert.equal(sum.groups.find((g) => g.email === 'rina@lab.id').activeCount, 2);
});

test('P0-P1: consent-gated invitations, addon seat proration, and team_sales_disabled handling', async () => {
  const now = new Date('2026-12-01T00:00:00Z');
  // Full 365 days -> Rp89.000
  assert.equal(prorateAddonSeatIdr('2027-12-01T00:00:00Z', now), 89000);
  // Half year (183 days) -> prorated ceil((183/365)*89000) = 44622
  assert.equal(prorateAddonSeatIdr('2027-06-02T00:00:00Z', now), Math.ceil((183 / 365) * 89000));
  // 5 days left -> Rp10.000 minimum floor
  assert.equal(prorateAddonSeatIdr('2026-12-06T00:00:00Z', now), 10000);
  // Expired / null -> fallback annual rate
  assert.equal(prorateAddonSeatIdr('2026-01-01T00:00:00Z', now), 89000);
  assert.equal(prorateAddonSeatIdr(null, now), 89000);

  // Unconsented 'invited' members are excluded from Supervisor Dashboard PIC groups & count
  const withInvited = summarizeSupervisorData(
    [{ id: '1', owner_id: 'u1', owner_email: 'spv@lab.id', pic_name: 'Supervisor', progress_pct: 50, archived: false }],
    [
      { user_id: 'u1', email: 'spv@lab.id', display_name: 'Supervisor', role: 'supervisor', status: 'active' },
      { user_id: null, email: 'sari@lab.id', display_name: 'Sari', role: 'pic', status: 'invited' },
    ],
  );
  assert.equal(withInvited.activePics, 1);
  assert.equal(withInvited.groups.some((g) => g.email === 'sari@lab.id'), false);

  // Accept, decline, and leave RPC payloads
  const rpcSpy = spy(reply(200, { ok: true, status: 'active' }));
  const client = createProClient({ url: 'https://x.supabase.co/', key: 'sb_publishable_test', fetch: rpcSpy });
  assert.equal((await client.teamManage('tok', 'accept', { member_id: 42 })).ok, true);
  assert.deepEqual(rpcSpy.calls[0].body, { p_action: 'accept', p_payload: { member_id: 42 } });
  assert.equal((await client.teamManage('tok', 'decline', { member_id: 42 })).ok, true);
  assert.deepEqual(rpcSpy.calls[1].body, { p_action: 'decline', p_payload: { member_id: 42 } });
  assert.equal((await client.teamManage('tok', 'leave', { member_id: 42 })).ok, true);
  assert.deepEqual(rpcSpy.calls[2].body, { p_action: 'leave', p_payload: { member_id: 42 } });

  // Unavailable/expired invitation maps to inviteGone
  const goneClient = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: reply(400, { message: 'Invitation is unavailable or expired' }),
  });
  assert.deepEqual(await goneClient.teamManage('tok', 'accept', { member_id: 99 }), { ok: false, error: 'inviteGone' });

  // Server-side TEAM_SALES_ENABLED=false returns 400 team_sales_disabled
  const disabledClient = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: reply(400, { error: 'team_sales_disabled' }),
  });
  assert.deepEqual(await disabledClient.startWebOrder('tok', 'team_6_year'), { ok: false, error: 'team_sales_disabled' });
});

test('listOrders, getOrderPlanLabel, and formatPaymentMethod format payment history', async () => {
  assert.equal(getOrderPlanLabel('pro_year', 'id'), 'Rancob Pro (1 Tahun)');
  assert.equal(getOrderPlanLabel('pro_year', 'en'), 'Rancob Pro (1 Year)');
  assert.equal(formatPaymentMethod('qris', 'id'), 'QRIS');
  assert.equal(formatPaymentMethod('bank_transfer', 'en'), 'Bank Transfer (VA)');
  assert.equal(formatPaymentMethod(null, 'id'), 'Pembayaran Online (Midtrans)');

  const rows = [{
    order_id: 'RANCOB-1',
    invoice_number: 'INV-RCB-202612-0001',
    plan_id: 'pro_year',
    amount_idr: 149000,
    status: 'paid',
  }];
  let seenUrl = '';
  const client = createProClient({
    url: 'https://x.supabase.co/',
    key: 'sb_publishable_test',
    fetch: async (u) => {
      seenUrl = u;
      return { ok: true, status: 200, json: async () => rows };
    },
  });
  const res = await client.listOrders('tok');
  assert.equal(res.ok, true);
  assert.deepEqual(res.orders, rows);
  assert.match(seenUrl, /\/rest\/v1\/rancob_web_orders\?select=order_id,invoice_number,/);

  const authErr = createProClient({ url: 'https://x.supabase.co/', key: 'k', fetch: reply(401, {}) });
  assert.deepEqual(await authErr.listOrders('bad'), { ok: false, error: 'badCode' });
});
