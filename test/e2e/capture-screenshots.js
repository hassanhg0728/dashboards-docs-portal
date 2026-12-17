// Regenerates the screenshots used in the README (docs/images/*.png) from the real UI,
// running against the real backend code and the sample workbook.
// Run with: npm run screenshots   (needs Playwright, see test/e2e/harness.js)
const fs = require('fs');
const path = require('path');
const { openPortal, loadPlaywright } = require('./harness');

if (!loadPlaywright()) {
  console.log('Playwright is not installed: npm install --save-dev playwright && npx playwright install chromium');
  process.exit(1);
}

const outDir = path.join(__dirname, '..', '..', 'docs', 'images');
fs.mkdirSync(outDir, { recursive: true });
const viewport = { width: 1360, height: 820 };

async function shot(name, options, steps) {
  const portal = await openPortal(Object.assign({ reducedMotion: true, viewport }, options));
  const { page } = portal;
  try {
    await page.waitForTimeout(1600);
    await steps(page, portal);
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(outDir, name + '.png') });
    if (portal.errors.length) throw new Error(name + ': browser errors: ' + portal.errors.join(' | '));
    console.log('saved', name + '.png');
  } finally {
    await portal.close();
  }
}

const scrollTo = (page, selector, offset = 0) => page.evaluate(([s, o]) => {
  document.documentElement.style.scrollBehavior = 'auto';
  document.querySelector(s).scrollIntoView();
  window.scrollBy(0, -o);          // leave room for the sticky header and filter bar
}, [selector, offset]);

const openCard = (page, title) => page.evaluate((t) => {
  [...document.querySelectorAll('#content-dashboards .dash-card')].find((e) => e.textContent.includes(t)).querySelector('.card-front').click();
}, title);

async function ask(page, question, expected) {
  await page.click('.btn-assistant-minimal');
  await page.waitForSelector('#assistant-chat-input', { state: 'visible', timeout: 10000 });
  await page.waitForTimeout(3500);   // let the intro finish
  await page.fill('#assistant-chat-input', question);
  await page.click('#btn-assistant-send');
  await page.waitForFunction((x) => document.body.innerText.includes(x), expected, { timeout: 10000 });
  await page.waitForTimeout(1200);
}

(async () => {
  await shot('01-home', { email: 'demo.user@example.com' }, async () => {});
  await shot('02-catalog', { email: 'demo.user@example.com' }, async (page) => { await scrollTo(page, '#content-dashboards', 230); });
  await shot('03-details-modal', { email: 'owner@example.com' }, async (page) => {
    await scrollTo(page, '#content-dashboards');
    await openCard(page, 'Collections Overview');
    await page.waitForSelector('#modal-details', { state: 'visible' });
  });
  await shot('04-ask-ai', { email: 'demo.user@example.com' }, async (page) => {
    await ask(page, 'Which region has the best recovery rate?', '70.0%');
  });
  await shot('05-docs-portal', { email: 'demo.user@example.com' }, async (page) => {
    await page.evaluate(() => setPortalMode('DOCUMENTS'));
    await page.waitForTimeout(1600);
  });
  await shot('06-register-item', { email: 'owner@example.com' }, async (page) => {
    await page.evaluate(() => document.getElementById('drawer-opt-register').click());
    await page.waitForTimeout(1500);
  });
  await shot('07-dark-catalog', { email: 'demo.user@example.com' }, async (page) => {
    await page.evaluate(() => setTheme('dark'));
    await page.waitForTimeout(600);
    await scrollTo(page, '#content-dashboards', 230);
  });
})().catch((e) => { console.error(e.message); process.exit(1); });
