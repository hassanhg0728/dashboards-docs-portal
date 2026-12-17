// Tests for src/Access.gs (code-access requests). Run with: node test/access.test.js
const { makeEnv, build } = require('./mockRuntime');
const assert = require('assert');
let passed = 0, failed = 0;
function t(name, body) {
  const env = makeEnv(); env.assert = assert;
  try { build(env, `(function(){ ${body} })();`)(env, require('crypto')); console.log('PASS', name); passed++; }
  catch (e) { console.log('FAIL', name, '->', e.message); failed++; }
}

t('request creates pending row, emails owner with review link only, escapes HTML', `
  const res = requestCodeAccess('Ops Panel', '<script>alert(1)</script> please');
  env.assert.strictEqual(res.success, true);
  env.assert.strictEqual(res.codeAccessState, 'PENDING');
  const rows = env.sheets['Access Requests'].rows;
  env.assert.strictEqual(rows.length, 2);
  env.assert.strictEqual(rows[1][6], 'Pending');
  env.assert.strictEqual(env.outbox.length, 1);
  const m = env.outbox[0];
  env.assert.strictEqual(m.to, 'owner@corp.com');
  env.assert.ok(m.htmlBody.includes('action=review&amp;token=') || m.htmlBody.includes('action=review&token='));
  env.assert.ok(!m.htmlBody.includes('<script>'));
  env.assert.ok(m.htmlBody.includes('&lt;script&gt;'));
  env.assert.ok(!/action=approve|action=aprovar|action=deny/.test(m.htmlBody));
`);

t('formula-like justification is neutralized in the sheet', `
  requestCodeAccess('Ops Panel', '=HYPERLINK("http://evil","x")');
  const row = env.sheets['Access Requests'].rows[1];
  env.assert.ok(row[7].startsWith("'="));
`);

t('duplicate pending request does not create a second row or email', `
  requestCodeAccess('Ops Panel', 'a');
  const res = requestCodeAccess('Ops Panel', 'b');
  env.assert.strictEqual(res.codeAccessState, 'PENDING');
  env.assert.strictEqual(env.sheets['Access Requests'].rows.length, 2);
  env.assert.strictEqual(env.outbox.length, 1);
`);

t('unknown dashboard and no-code category are rejected', `
  env.assert.strictEqual(requestCodeAccess('Does Not Exist', 'x').success, false);
  env.assert.strictEqual(requestCodeAccess('Goals 2026', 'x').success, false);
  env.assert.strictEqual(env.outbox.length, 0);
`);

t('owner requesting own dashboard gets ALLOWED without a request', `
  env.user = { name: 'Owner', email: 'OWNER@corp.com' };
  const res = requestCodeAccess('Ops Panel', 'x');
  env.assert.strictEqual(res.codeAccessState, 'ALLOWED');
  env.assert.ok(!env.sheets['Access Requests']);
`);

t('mail failure rolls the row back', `
  env.mailFails = true;
  const res = requestCodeAccess('Ops Panel', 'x');
  env.assert.strictEqual(res.success, false);
  env.assert.strictEqual(env.sheets['Access Requests'].rows.length, 1);
`);

t('pending cap per user', `
  let last;
  for (let i = 1; i <= 12; i++) last = requestCodeAccess('Panel ' + i, 'x');
  env.assert.strictEqual(env.sheets['Access Requests'].rows.length, 11); // header + 10
  env.assert.strictEqual(last.success, false);
`);

t('non-owner cannot approve; status unchanged', `
  requestCodeAccess('Ops Panel', 'x');
  const token = env.sheets['Access Requests'].rows[1][0];
  env.user = { name: 'Mallory', email: 'mallory@corp.com' };
  const res = respondToAccessRequest(token, 'approve');
  env.assert.strictEqual(res.success, false);
  env.assert.strictEqual(env.sheets['Access Requests'].rows[1][6], 'Pending');
  env.assert.strictEqual(env.sheets.Dashboards.rows[1][14], '');
`);

t('requester cannot approve own request', `
  requestCodeAccess('Ops Panel', 'x');
  const token = env.sheets['Access Requests'].rows[1][0];
  const res = respondToAccessRequest(token, 'approve');
  env.assert.strictEqual(res.success, false);
`);

t('anonymous (no identity) cannot respond', `
  requestCodeAccess('Ops Panel', 'x');
  const token = env.sheets['Access Requests'].rows[1][0];
  env.user = { name: 'Anon', email: '' };
  env.assert.strictEqual(respondToAccessRequest(token, 'approve').success, false);
`);

t('owner approves: status, Code Access cell and requester email', `
  requestCodeAccess('Ops Panel', 'x');
  const token = env.sheets['Access Requests'].rows[1][0];
  env.user = { name: 'Owner', email: 'owner@corp.com' };
  const res = respondToAccessRequest(token, 'approve');
  env.assert.strictEqual(res.success, true);
  env.assert.strictEqual(env.sheets['Access Requests'].rows[1][6], 'Approved');
  env.assert.ok(env.sheets['Access Requests'].rows[1][8] instanceof Date);
  const header = env.sheets.Dashboards.rows[0];
  const iAccess = header.indexOf('Code Access');
  env.assert.strictEqual(env.sheets.Dashboards.rows[1][iAccess], 'req@corp.com');
  env.assert.strictEqual(env.outbox.length, 2);
  env.assert.strictEqual(env.outbox[1].to, 'req@corp.com');
  const map = getUserRequestMap_(env.ss, 'req@corp.com');
  env.assert.strictEqual(map['ops panel'], 'approved');
`);

t('answered request cannot be answered again (single use)', `
  requestCodeAccess('Ops Panel', 'x');
  const token = env.sheets['Access Requests'].rows[1][0];
  env.user = { name: 'Owner', email: 'owner@corp.com' };
  respondToAccessRequest(token, 'deny');
  env.assert.strictEqual(env.sheets['Access Requests'].rows[1][6], 'Denied');
  const again = respondToAccessRequest(token, 'approve');
  env.assert.strictEqual(again.success, false);
  env.assert.strictEqual(env.sheets['Access Requests'].rows[1][6], 'Denied');
`);

t('expired request cannot be approved and is ignored in the user map', `
  requestCodeAccess('Ops Panel', 'x');
  const sheet = env.sheets['Access Requests'];
  sheet.rows[1][1] = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  env.assert.strictEqual(Object.keys(getUserRequestMap_(env.ss, 'req@corp.com')).length, 0);
  env.user = { name: 'Owner', email: 'owner@corp.com' };
  const res = respondToAccessRequest(sheet.rows[1][0], 'approve');
  env.assert.strictEqual(res.success, false);
  env.assert.strictEqual(sheet.rows[1][6], 'Expired');
  env.assert.strictEqual(env.sheets.Dashboards.rows[1][14], '');
`);

t('after expiry the user can send a new request', `
  requestCodeAccess('Ops Panel', 'x');
  env.sheets['Access Requests'].rows[1][1] = new Date(Date.now() - 8 * 24 * 3600 * 1000);
  const res = requestCodeAccess('Ops Panel', 'again');
  env.assert.strictEqual(res.codeAccessState, 'PENDING');
  env.assert.strictEqual(env.sheets['Access Requests'].rows.length, 3);
`);

t('invalid token / decision are rejected', `
  env.user = { name: 'Owner', email: 'owner@corp.com' };
  env.assert.strictEqual(respondToAccessRequest("'; DROP --", 'approve').success, false);
  env.user = { name: 'Req User', email: 'req@corp.com' };
  requestCodeAccess('Ops Panel', 'x');
  env.user = { name: 'Owner', email: 'owner@corp.com' };
  const token = env.sheets['Access Requests'].rows[1][0];
  env.assert.strictEqual(respondToAccessRequest(token, 'maybe').success, false);
`);

t('review page: owner sees buttons, others see nothing sensitive, HTML escaped', `
  env.user = { email: 'a<img/src=x/onerror=alert(1)>@corp.com' };
  requestCodeAccess('Ops Panel', '<b>hi</b>');
  const token = env.sheets['Access Requests'].rows[1][0];
  env.user = { name: 'Mallory', email: 'mallory@corp.com' };
  const denied = renderAccessReviewPage_(token);
  env.assert.ok(denied.html.includes('Not authorized'));
  env.assert.ok(!denied.html.includes('Ops Panel'));
  env.user = { name: 'Owner', email: 'owner@corp.com' };
  const page = renderAccessReviewPage_(token);
  env.assert.ok(page.html.includes('respondToAccessRequest'));
  env.assert.ok(page.html.includes('Allow code access'));
  env.assert.ok(!page.html.includes('<img src=x'));
  env.assert.ok(!page.html.includes('<b>hi</b>'));
  env.assert.strictEqual(env.sheets['Access Requests'].rows[1][6], 'Pending'); // opening the page changes nothing
  env.assert.ok(renderAccessReviewPage_('nope').html.includes('Invalid link'));
`);

t('approved wins in user map even if a later denied row exists', `
  requestCodeAccess('Ops Panel', 'x');
  const sheet = env.sheets['Access Requests'];
  sheet.rows.push(sheet.rows[1].slice()); sheet.rows[1][6] = 'Approved'; sheet.rows[2][6] = 'Denied';
  env.assert.strictEqual(getUserRequestMap_(env.ss, 'req@corp.com')['ops panel'], 'approved');
`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
