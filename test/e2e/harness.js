// Browser test harness.
//
// Loads the real web UI (Index.html + Styles.html + Scripts.html) in headless Chromium and replaces
// google.script.run with a bridge to the real backend code (src/*.gs) running in Node on top of the
// sample workbook. A call to a function that does not exist, or that is private (name ends with "_"),
// fails exactly as it would in Apps Script, so a broken UI <-> backend contract shows up here.
//
// Requires Playwright (npm install --save-dev playwright && npx playwright install chromium).

const fs = require('fs');
const path = require('path');
const { makeEnv, build } = require('../mockRuntime');

const root = path.join(__dirname, '..', '..');
const src = process.env.PORTAL_SRC || path.join(root, 'src');   // PORTAL_SRC lets a refactoring compare two versions

function loadPlaywright() {
  const candidates = ['playwright', '/opt/npm-tools/node_modules/playwright'];
  for (const name of candidates) {
    try { return require(name); } catch (e) { /* try the next one */ }
  }
  return null;
}

/** Index.html with the Styles and Scripts includes expanded, as the web app serves it. */
function assemblePage() {
  const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');
  return read('Index.html')
    .replace(/<\?!=\s*include\('Styles'\);?\s*\?>/, () => read('Styles.html'))
    .replace(/<\?!=\s*include\('Scripts'\);?\s*\?>/, () => read('Scripts.html'));
}

/** Backend environment holding the sample workbook. */
function makeBackend(options = {}) {
  const env = makeEnv();
  const Sheet = env.sheets.Dashboards.constructor;
  const data = JSON.parse(fs.readFileSync(path.join(root, 'sample-data', 'Sample_Portal_Workbook.json'), 'utf8'));
  env.sheets = {};
  Object.keys(data).forEach((name) => { env.sheets[name] = new Sheet(name, data[name]); });
  env.user = { email: options.email === undefined ? 'demo.user@example.com' : options.email };
  if (options.demo) env.scriptProps.PORTAL_DEMO_MODE = 'true';
  env.calls = [];

  /** Runs one server function the way google.script.run would. */
  env.callServer = (name, args) => {
    env.calls.push(name);
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) return { error: 'Invalid function name: ' + name };
    env.__args = args;
    try {
      const body = `
        if (typeof ${name} !== 'function') return JSON.stringify({ error: 'Script function not found: ${name}' });
        const value = ${name}(...env.__args);
        return JSON.stringify({ value: value === undefined ? null : value });`;
      return JSON.parse(build(env, `return (function(){ ${body} })();`)(env, require('crypto')));
    } catch (e) {
      return { error: e.message };
    }
  };
  return env;
}

const BRIDGE = `
(() => {
  // Wraps server responses so that reading a field the server never sent is recorded in window.__missing.
  window.__missing = [];
  const IGNORE = new Set(['then', 'toJSON', 'constructor', 'length', 'prototype', 'nodeType', 'tagName', '$$typeof', 'asymmetricMatch', 'toString', 'valueOf']);
  function watch(fn, value, path) {
    path = path || fn;
    if (!value || typeof value !== 'object') return value;
    return new Proxy(value, {
      get(target, prop, receiver) {
        if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver);
        // "notes" is a lookup table keyed by title: asking for a title without a note is normal.
        if (!(prop in target) && !IGNORE.has(prop) && !/(^|\\.)notes$/.test(path)) window.__missing.push(path + '.' + prop);
        const v = Reflect.get(target, prop, receiver);
        return (v && typeof v === 'object') ? watch(fn, v, path + '.' + (Array.isArray(target) ? '[]' : prop)) : v;
      }
    });
  }
  function runner(onSuccess, onFailure) {
    return new Proxy({}, {
      get(_, prop) {
        if (prop === 'withSuccessHandler') return (fn) => runner(fn, onFailure);
        if (prop === 'withFailureHandler') return (fn) => runner(onSuccess, fn);
        if (prop === 'withUserObject') return () => runner(onSuccess, onFailure);
        return (...args) => {
          window.__server(String(prop), JSON.stringify(args)).then((json) => {
            const out = JSON.parse(json);
            if (out.error) { if (onFailure) onFailure(new Error(out.error)); else console.error('server error: ' + out.error); }
            else if (onSuccess) onSuccess(watch(String(prop), out.value));
          });
        };
      }
    });
  }
  window.google = { script: { run: runner(null, null) } };
})();`;

/**
 * Opens the page. Returns { page, browser, env, errors, close }.
 * errors collects uncaught exceptions, console errors and failed server calls.
 */
async function openPortal(options = {}) {
  const playwright = loadPlaywright();
  if (!playwright) return null;

  const env = makeBackend(options);
  const browser = await playwright.chromium.launch();
  const context = await browser.newContext({
    viewport: options.viewport || { width: 1440, height: 900 },
    reducedMotion: options.reducedMotion ? 'reduce' : 'no-preference'
  });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const text = m.text();
    if (/Failed to load resource|net::ERR/i.test(text)) return;   // fonts / CDN are blocked on purpose
    errors.push('console: ' + text);
  });

  // The sandbox has no network: answer every external request with an empty success.
  await page.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('http://portal.test/')) return route.continue();
    const type = route.request().resourceType();
    if (type === 'script') return route.fulfill({ status: 200, contentType: 'application/javascript', body: '' });
    if (type === 'stylesheet') return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
    return route.fulfill({ status: 200, body: '' });
  });

  await page.exposeFunction('__server', (name, argsJson) => JSON.stringify(env.callServer(name, JSON.parse(argsJson))));
  await page.addInitScript(BRIDGE);

  const html = assemblePage();
  await page.route('http://portal.test/', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
  await page.goto('http://portal.test/');

  return {
    page, browser, env, errors,
    close: () => browser.close()
  };
}

module.exports = { openPortal, loadPlaywright, assemblePage, makeBackend };
