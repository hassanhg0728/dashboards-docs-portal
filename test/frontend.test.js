// Structural checks for the web UI files (src/Index.html, Styles.html, Scripts.html).
// Run with: node test/frontend.test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = path.join(__dirname, '..', 'src');
const read = (name) => fs.readFileSync(path.join(src, name), 'utf8');
let passed = 0, failed = 0;

function t(name, fn) {
  try { fn(); console.log('PASS', name); passed++; }
  catch (e) { console.log('FAIL', name, '->', e.message); failed++; }
}

const index = read('Index.html');
const styles = read('Styles.html');
const scripts = read('Scripts.html');
const includes = [...index.matchAll(/<\?!=\s*include\('([^']+)'\);?\s*\?>/g)].map(m => m[1]);

t('Index.html includes Styles and Scripts, once each, in that order', () => {
  assert.deepStrictEqual(includes, ['Styles', 'Scripts']);
});

t('every included file exists in src/', () => {
  includes.forEach(name => assert.ok(fs.existsSync(path.join(src, name + '.html')), name));
});

t('Index.html has no other template scriptlets', () => {
  const stripped = index.replace(/<\?!=\s*include\('[^']+'\);?\s*\?>/g, '');
  assert.ok(!stripped.includes('<?'));
});

t('Index.html keeps no inline <style> or inline <script> blocks (only the external library tag)', () => {
  assert.ok(!/<style[\s>]/i.test(index));
  const inlineScripts = [...index.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/gi)];
  assert.strictEqual(inlineScripts.length, 0);
  const external = [...index.matchAll(/<script[^>]*\bsrc="([^"]+)"/gi)].map(m => m[1]);
  external.forEach(url => assert.ok(/^https:\/\/cdnjs\.cloudflare\.com\//.test(url), url));
});

t('Styles.html is exactly one <style> block', () => {
  assert.ok(styles.trimStart().startsWith('<style>'));
  assert.ok(styles.trimEnd().endsWith('</style>'));
  assert.strictEqual((styles.match(/<style>/g) || []).length, 1);
  assert.strictEqual((styles.match(/<\/style>/g) || []).length, 1);
});

t('Scripts.html is exactly one <script> block', () => {
  assert.ok(scripts.trimStart().startsWith('<script>'));
  assert.ok(scripts.trimEnd().endsWith('</script>'));
  assert.strictEqual((scripts.match(/<script>/g) || []).length, 1);
});

t('Index.html is one complete document', () => {
  assert.ok(index.startsWith('<!DOCTYPE html>'));
  assert.strictEqual((index.match(/<body[\s>]/g) || []).length, 1);
  assert.strictEqual((index.match(/<\/body>/g) || []).length, 1);
  assert.strictEqual((index.match(/<\/html>/g) || []).length, 1);
});

t('the script block cannot be closed early by text inside the JavaScript', () => {
  // A literal </script> inside the code would end the block and break the page.
  assert.strictEqual((scripts.match(/<\/script>/gi) || []).length, 1);
  assert.strictEqual((styles.match(/<\/style>/gi) || []).length, 1);
});

t('the page never sends the server anything through the URL or reads secrets', () => {
  assert.ok(!/api[_-]?key/i.test(index + scripts));
  assert.ok(!/AIza[0-9A-Za-z_-]{20,}/.test(index + scripts + styles));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
