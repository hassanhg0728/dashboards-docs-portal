// End-to-end tests: the real UI talking to the real backend code (see harness.js).
// Run with: node test/e2e/portal.e2e.js   (needs Playwright; skips itself when it is not installed)
const assert = require('assert');
const { openPortal, loadPlaywright } = require('./harness');

if (!loadPlaywright()) {
  console.log('SKIP end-to-end tests: Playwright is not installed (npm install --save-dev playwright && npx playwright install chromium)');
  process.exit(0);
}

let passed = 0, failed = 0;
async function scenario(name, options, fn) {
  const portal = await openPortal(options);
  try {
    await portal.page.waitForSelector('#content-dashboards .dash-card, #content-dashboards .empty-state, .dash-card', { timeout: 8000 }).catch(() => {});
    await portal.page.waitForTimeout(600);
    await fn(portal);
    assert.deepStrictEqual(portal.errors, [], 'browser errors: ' + portal.errors.join(' | '));
    const missing = await portal.page.evaluate(() => [...new Set(window.__missing)]);
    assert.deepStrictEqual(missing, [], 'the UI read fields the server never sent: ' + missing.join(', '));
    console.log('PASS', name); passed++;
  } catch (e) {
    console.log('FAIL', name, '->', e.message.split('\n')[0]); failed++;
    if (process.env.E2E_SHOTS) await portal.page.screenshot({ path: `/tmp/e2e-fail-${passed + failed}.png` });
  } finally {
    await portal.close();
  }
}

const text = (page, selector) => page.evaluate((s) => (document.querySelector(s) || {}).textContent || '', selector);
const openCard = (page, title) => page.evaluate((t) => {
  const card = [...document.querySelectorAll('#content-dashboards .dash-card')].find((e) => e.textContent.includes(t));
  card.querySelector('.card-front').click();
}, title);
const openAssistant = async (page) => {
  await page.click('.btn-assistant-minimal');
  await page.waitForSelector('#assistant-chat-input', { state: 'visible', timeout: 10000 });
};
const titles = (page) => page.evaluate(() => [...new Set([...document.querySelectorAll('#content-dashboards .card-title')].map((e) => e.textContent.trim()))]);

(async () => {
  await scenario('the page loads and shows the catalog, the user and the KPIs', {}, async ({ page, env }) => {
    assert.deepStrictEqual(env.calls.slice(0, 1), ['getPortalData']);
    const names = await titles(page);
    assert.strictEqual(names.length, 7, names.join(', '));
    assert.ok(names.includes('Collections Overview'));
    assert.strictEqual((await text(page, '#count-total')).trim(), '7');
    assert.strictEqual((await text(page, '#count-review')).trim(), '1');   // SLA Monitor is "Under review"
    assert.ok((await text(page, '#drawer-user-name')).includes('Demo User'));
    assert.ok((await text(page, '#drawer-user-email')).includes('demo.user@example.com'));
  });

  await scenario('the top navigation lists the categories coming from the server', {}, async ({ page }) => {
    const nav = await page.evaluate(() => document.getElementById('nav-categories').innerText);
    for (const label of ['General Operations', 'Indicators & Planning', 'Manuals & Processes']) assert.ok(nav.includes(label), label + ' missing in: ' + nav);
  });

  await scenario('filtering by category keeps only that category', {}, async ({ page }) => {
    await page.evaluate(() => selectCategory('General Operations'));
    await page.waitForTimeout(500);
    assert.strictEqual((await titles(page)).length, 5);
    await page.evaluate(() => selectCategory('Annual Goals'));
    await page.waitForTimeout(500);
    const goals = await titles(page);
    assert.deepStrictEqual(goals, ['Annual Collection Goals 2026']);
  });

  await scenario('search filters by title', {}, async ({ page }) => {
    await page.evaluate(() => selectCategory('ALL'));
    await page.fill('#search-filter', 'aging');
    await page.waitForTimeout(500);
    assert.deepStrictEqual(await titles(page), ['Aging Analysis']);
  });

  await scenario('opening a dashboard shows its details and the request-code button', {}, async ({ page }) => {
    await openCard(page, 'Collections Overview');
    await page.waitForSelector('#modal-details', { state: 'visible', timeout: 5000 });
    assert.ok((await text(page, '#modal-title')).includes('Collections Overview'));
    assert.ok((await text(page, '#modal-maintainer')).includes('Collections Analytics Team'));
    const slot = await text(page, '#modal-code-action-slot');
    assert.ok(/request|solicitar/i.test(slot), 'code action slot: ' + slot);
  });

  await scenario('requesting code access goes through the backend and emails the owner', {}, async ({ page, env }) => {
    await openCard(page, 'Collections Overview');
    await page.waitForSelector('#modal-details', { state: 'visible' });
    await page.evaluate(() => { const b = document.querySelector('#modal-code-action-slot button'); b.click(); });
    await page.waitForSelector('#request-code-reason', { state: 'visible', timeout: 5000 });
    await page.fill('#request-code-reason', 'I need it to audit the recovery formula');
    await page.click('#btn-confirm-request');
    await page.waitForFunction(() => /sent|enviad/i.test(document.getElementById('feedback-request').textContent), null, { timeout: 5000 });
    assert.ok(env.calls.includes('requestCodeAccess'));
    assert.strictEqual(env.outbox.length, 1);
    assert.strictEqual(env.outbox[0].to, 'owner@example.com');
    assert.ok(env.sheets['Access Requests'].rows[1].includes('Pending'));
  });

  await scenario('the AI assistant answers a numeric question with data and a chart', {}, async ({ page, env }) => {
    await openAssistant(page);
    await page.fill('#assistant-chat-input', 'Which region has the best recovery rate?');
    await page.click('#btn-assistant-send');
    await page.waitForFunction(() => document.getElementById('assistant-messages-stream').innerText.includes('West'), null, { timeout: 8000 });
    assert.ok(env.calls.includes('askAssistant'));
    const stream = await page.evaluate(() => document.getElementById('assistant-messages-stream').innerText);
    assert.ok(stream.includes('70.0%'), stream.slice(0, 300));
    const bars = await page.evaluate(() => [...document.querySelectorAll('#assistant-messages-stream .assistant-bar-row')].map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
    assert.deepStrictEqual(bars.map((b) => b.split(' ')[0]), ['North', 'South', 'East', 'West', 'Central', 'Metro']);
    assert.ok(bars.some((b) => b.startsWith('West') && b.includes('70')), bars.join(' | '));
    const sources = await text(page, '#assistant-messages-stream .assistant-sources-row');
    assert.ok(sources.includes('Collections Overview'), sources);
  });

  await scenario('registering a new dashboard adds it to the catalog', {}, async ({ page, env }) => {
    await page.evaluate(() => document.getElementById('drawer-opt-register').click());
    await page.waitForSelector('#form-register-material', { state: 'visible', timeout: 5000 });
    await page.fill('#reg-title', 'Collections Heatmap');
    await page.fill('#reg-link', 'https://lookerstudio.google.com/reporting/heatmap');
    await page.selectOption('#reg-category', 'General Operations');
    await page.fill('#reg-maintainer', 'Demo User');
    await page.selectOption('#reg-status', 'Up to date');
    await page.selectOption('#reg-refresh', 'Weekly');
    await page.fill('#reg-description', 'Heatmap of overdue balances by region.');
    await page.click('#btn-submit-registration');
    await page.waitForFunction(() => /registered|success|cadastrad/i.test(document.getElementById('reg-feedback').textContent), null, { timeout: 5000 });
    assert.ok(env.calls.includes('registerMaterial'));
    const row = env.sheets.Dashboards.rows.find((r) => r[0] === 'Collections Heatmap');
    assert.ok(row, 'row was not written');
    await page.waitForFunction(() => document.getElementById('count-total').textContent.trim() === '8', null, { timeout: 6000 });
  });

  await scenario('a rejected registration shows the server message', {}, async ({ page, env }) => {
    await page.evaluate(() => document.getElementById('drawer-opt-register').click());
    await page.waitForSelector('#form-register-material', { state: 'visible' });
    await page.fill('#reg-title', 'Insecure');
    await page.fill('#reg-link', 'http://insecure.example.com');
    await page.fill('#reg-maintainer', 'Demo User');
    await page.evaluate(() => { document.getElementById('reg-link').type = 'text'; });   // bypass the browser's own validation
    await page.click('#btn-submit-registration');
    await page.waitForFunction(() => /https/i.test(document.getElementById('reg-feedback').textContent), null, { timeout: 5000 });
    assert.ok(!env.sheets.Dashboards.rows.some((r) => r[0] === 'Insecure'));
  });

  await scenario('a note is saved on the server and comes back with the portal data', {}, async ({ page, env }) => {
    await page.evaluate(() => openNoteModal(1, true));
    await page.waitForSelector('#note-textarea', { state: 'visible', timeout: 5000 });
    await page.fill('#note-textarea', 'Check the East region before the monthly review');
    await page.click('#btn-save-note');
    await page.waitForFunction(() => !document.getElementById('btn-save-note').disabled, null, { timeout: 5000 });
    assert.ok(env.calls.includes('saveUserNote'));
    const stored = Object.values(env.props).map((v) => JSON.parse(v));
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0].t, 'Check the East region before the monthly review');
    const portalData = env.callServer('getPortalData', []).value;
    assert.strictEqual(portalData.notes[stored[0].k].text, 'Check the East region before the monthly review');
  });

  await scenario('switching to the documentation portal lists the documents', {}, async ({ page }) => {
    await page.evaluate(() => setPortalMode('DOCUMENTS'));
    await page.waitForTimeout(1200);
    const docs = await titles(page);
    assert.ok(docs.includes('Collections Policy Handbook'), docs.join(', '));
    assert.strictEqual(docs.length, 5);
  });

  await scenario('the owner sees their dashboards and flipping the status updates the sheet and the card', { email: 'owner@example.com' }, async ({ page, env }) => {
    assert.strictEqual((await text(page, '#badge-my-dashboards')).trim(), '5');
    const statusColumn = env.sheets.Dashboards.rows[0].indexOf('Status');
    const before = env.sheets.Dashboards.rows.map((r) => r[statusColumn]);

    const clicked = await page.evaluate(() => {
      const pill = document.querySelector('#content-dashboards .status-pill.editable');
      const card = pill.closest('.dash-card');
      pill.click();
      return card.querySelector('.card-title').textContent.trim();
    });
    await page.waitForFunction(() => /review/i.test(document.querySelector('#content-dashboards .status-pill.editable').textContent), null, { timeout: 5000 });

    const after = env.sheets.Dashboards.rows.map((r) => r[statusColumn]);
    const changed = after.map((v, i) => (v !== before[i] ? env.sheets.Dashboards.rows[i][0] + ': ' + before[i] + ' -> ' + v : null)).filter(Boolean);
    assert.deepStrictEqual(changed, [clicked + ': Up to date -> Under review']);
    assert.strictEqual((await text(page, '#count-review')).trim(), '2');   // SLA Monitor + the one just flipped
  });

  await scenario('someone who does not own a dashboard sees no editable status pills', { email: 'stranger@example.com' }, async ({ page, env }) => {
    const editable = await page.evaluate(() => document.querySelectorAll('#content-dashboards .status-pill.editable').length);
    assert.strictEqual(editable, 0);
    // even if the browser is tampered with, the server refuses
    const attempt = env.callServer('updateMaterialStatus', [{ title: 'Collections Overview', newStatus: 'Under review', isDocument: false }]);
    assert.strictEqual(attempt.value.success, false);
  });

  await scenario('the hero is always dark, whatever the page theme is', {}, async ({ page }) => {
    const read = (selector, variable) => page.evaluate(([sel, v]) => getComputedStyle(document.querySelector(sel)).getPropertyValue(v).trim(), [selector, variable]);
    // default page theme is light: the catalog is light, the hero is already dark
    assert.strictEqual(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light');
    assert.strictEqual(await read('#hero-home', '--hero-title-color'), '#FFFFFF');
    assert.strictEqual(await read('#hero-home', '--hero-bg'), '#0A0A0A');
    assert.strictEqual(await read('#content-dashboards', '--card-bg'), '#FFFFFF');
    // night theme: the catalog follows, the hero does not change
    await page.evaluate(() => setTheme('dark'));
    await page.waitForTimeout(300);
    assert.strictEqual(await read('#hero-home', '--hero-bg'), '#0A0A0A');
    assert.strictEqual(await read('#content-dashboards', '--card-bg'), '#161B22');
    // back to light, and in the Docs Portal the hero uses the night blue accent
    await page.evaluate(() => setTheme('light'));
    await page.evaluate(() => setPortalMode('DOCUMENTS'));
    await page.waitForTimeout(600);
    assert.strictEqual(await read('#hero-home', '--accent-rgb'), '59, 130, 246');
    assert.strictEqual(await read('#content-dashboards', '--accent-rgb'), '37, 99, 235');
    assert.strictEqual(await read('#hero-home', '--assistant-panel-bg'), 'rgba(12, 14, 20, 0.76)');   // assistant mode shares the hero
  });

  await scenario('the demo profile loads, answers with the native engine and refuses writes', { demo: true, email: '' }, async ({ page, env }) => {
    const names = await titles(page);
    assert.strictEqual(names.length, 7);
    await openAssistant(page);
    await page.fill('#assistant-chat-input', 'show contact effectiveness by channel');
    await page.click('#btn-assistant-send');
    await page.waitForFunction(() => document.getElementById('assistant-messages-stream').innerText.includes('WhatsApp'), null, { timeout: 8000 });
    const reply = env.callServer('registerMaterial', [{ title: 'x' }]);
    assert.strictEqual(reply.value.success, false);
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
