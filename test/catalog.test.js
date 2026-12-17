// Tests for src/Catalog.gs, src/Portal.gs and src/Setup.gs.
// Run with: node test/catalog.test.js
const { makeEnv, build } = require('./mockRuntime');
const assert = require('assert');
let passed = 0, failed = 0;

function t(name, body) {
  const env = makeEnv(); env.assert = assert;
  try { build(env, `(function(){ ${body} })();`)(env, require('crypto')); console.log('PASS', name); passed++; }
  catch (e) { console.log('FAIL', name, '->', e.message); failed++; }
}

/* ---------- Catalog ---------- */

t('stranger sees catalog but never receives the code link', `
  env.user = { email: 'stranger@corp.com' };
  const data = getPortalData();
  env.assert.strictEqual(data.success, true);
  const ops = data.dashboards.find(d => d.title === 'Ops Panel');
  env.assert.strictEqual(ops.codeAccessState, 'NO_PERMISSION');
  env.assert.strictEqual(ops.codeLink, '');
  env.assert.ok(!JSON.stringify(data).includes('code.example'));
`);

t('owner, listed user and approved requester get ALLOWED + link; pending gets PENDING', `
  env.user = { email: 'OWNER@corp.com' };
  let ops = getPortalData().dashboards.find(d => d.title === 'Ops Panel');
  env.assert.strictEqual(ops.codeAccessState, 'ALLOWED');
  env.assert.strictEqual(ops.isOwner, true);
  env.assert.ok(ops.codeLink.startsWith('https://code.example/'));

  env.sheets.Dashboards.rows[1][14] = 'friend@corp.com, other@corp.com';
  env.user = { email: 'friend@corp.com' };
  env.assert.strictEqual(getPortalData().dashboards[0].codeAccessState, 'ALLOWED');

  env.user = { email: 'req@corp.com' };
  requestCodeAccess('Panel 1', 'please');
  let p1 = getPortalData().dashboards.find(d => d.title === 'Panel 1');
  env.assert.strictEqual(p1.codeAccessState, 'PENDING');
  env.assert.strictEqual(p1.codeLink, '');

  const token = env.sheets['Access Requests'].rows[1][0];
  env.user = { email: 'owner@corp.com' };
  respondToAccessRequest(token, 'approve');
  env.user = { email: 'req@corp.com' };
  p1 = getPortalData().dashboards.find(d => d.title === 'Panel 1');
  env.assert.strictEqual(p1.codeAccessState, 'ALLOWED');
  env.assert.ok(p1.codeLink.includes('Panel%201'));
`);

t('Indicators & Planning items have code access disabled even for the owner', `
  env.user = { email: 'owner@corp.com' };
  const goals = getPortalData().dashboards.find(d => d.title === 'Goals 2026');
  env.assert.strictEqual(goals.codeAccessState, 'DISABLED');
  env.assert.strictEqual(goals.codeLink, '');
`);

t('categories and subcategories are normalized', `
  const rows = env.sheets.Dashboards.rows;
  rows[1][1] = 'Annual Goals';          // category typed as the subcategory
  rows[2][1] = 'Manuals and Processes'; // alias
  rows[3][1] = '';                      // blank
  rows[4][1] = 'General Operations'; rows[4][2] = 'Annual Goals'; // subcategory on the wrong category
  env.user = { email: 'x@corp.com' };
  const d = getPortalData().dashboards;
  env.assert.strictEqual(d[0].category, 'Indicators & Planning');
  env.assert.strictEqual(d[0].subcategory, 'Annual Goals');
  env.assert.strictEqual(d[1].category, 'Manuals & Processes');
  env.assert.strictEqual(d[2].category, 'General');
  env.assert.strictEqual(d[3].subcategory, '');
`);

t('rows without title or link are skipped; defaults are applied', `
  const rows = env.sheets.Dashboards.rows;
  rows[1][0] = '';          // no title
  rows[2][5] = '';          // no link
  env.user = { email: 'x@corp.com' };
  const data = getPortalData();
  env.assert.strictEqual(data.dashboards.length, 12);
  env.assert.strictEqual(data.dashboards[0].refresh, 'Daily');
  env.assert.strictEqual(data.dashboards[0].status, 'Up to date');
`);

t('documents tab: default category, type detection and internal links', `
  const H = ['Title','Type','Category','Description','Link'];
  env.sheets.Documents = new (env.sheets.Dashboards.constructor)('Documents', [H,
    ['Runbook','', '', 'How to', 'https://docs.google.com/document/d/DOC1/edit'],
    ['Sample data','', '', 'Demo tab', 'internal:Sample Data'],
    ['Leak attempt','', '', 'x', 'internal:Access Requests']]);
  env.sheets['Sample Data'] = new (env.sheets.Dashboards.constructor)('Sample Data', [['a']]);
  env.user = { email: 'x@corp.com' };
  const docs = getPortalData().documents;
  env.assert.strictEqual(docs.length, 3);
  env.assert.strictEqual(docs[0].category, 'Manuals & Processes');
  env.assert.strictEqual(docs[0].documentType, 'Google Docs');
  env.assert.strictEqual(docs[0].codeAccessState, 'DISABLED');
  env.assert.ok(docs[1].link.startsWith('https://docs.google.com/spreadsheets/d/MASTER/edit#gid='));
  env.assert.strictEqual(docs[1].originalLink, 'internal:Sample Data');
  env.assert.strictEqual(docs[2].link, '#');   // reserved tab is never exposed
  env.assert.ok(docs[0].id >= 100000);
`);

t('missing Dashboards tab returns a failure with fixed categories', `
  delete env.sheets.Dashboards;
  const data = getPortalData();
  env.assert.strictEqual(data.success, false);
  env.assert.ok(data.message.includes('Dashboards'));
  env.assert.strictEqual(data.categories.length, 3);
`);

/* ---------- Portal: profile, notes, doGet ---------- */

t('profile is derived from the email; unknown account gets the guest profile', `
  env.user = { email: 'jane.doe@corp.com' };
  let p = getUserProfile();
  env.assert.deepStrictEqual([p.name, p.shortName, p.initials], ['Jane Doe', 'Jane Doe', 'JD']);
  env.user = { email: 'ana.maria.souza@corp.com' };
  p = getUserProfile();
  env.assert.deepStrictEqual([p.name, p.shortName, p.initials], ['Ana Maria Souza', 'Ana Souza', 'AS']);
  env.user = { email: 'bob@corp.com' };
  env.assert.strictEqual(getUserProfile().initials, 'BO');
  env.user = { email: '' };
  p = getUserProfile();
  env.assert.deepStrictEqual([p.name, p.email, p.initials], ['Colleague', '', 'CO']);
`);

t('notes: save, update, read back, delete; stored one property per note', `
  env.user = { email: 'x@corp.com' };
  let r = saveUserNote('Ops Panel', 'first <b>note</b>');
  env.assert.strictEqual(r.success, true);
  env.assert.strictEqual(r.notes['Ops Panel'].text, 'first <b>note</b>');
  saveUserNote('Ops Panel', 'edited');
  saveUserNote('Panel 1', 'other');
  env.assert.strictEqual(Object.keys(env.props).length, 2);
  env.assert.ok(Object.keys(env.props).every(k => k.startsWith('PORTAL_NOTE_') && !k.includes('Ops')));
  env.assert.strictEqual(getUserNotes()['Ops Panel'].text, 'edited');
  r = saveUserNote('Ops Panel', '   ');
  env.assert.strictEqual(r.success, true);
  env.assert.strictEqual(Object.keys(getUserNotes()).length, 1);
  env.assert.strictEqual(getPortalData().notes['Panel 1'].text, 'other');
`);

t('notes: invalid key, too-long text and count cap are rejected', `
  env.assert.strictEqual(saveUserNote('', 'x').success, false);
  env.assert.strictEqual(saveUserNote('k'.repeat(201), 'x').success, false);
  env.assert.strictEqual(saveUserNote('a', 'x'.repeat(CONFIG.NOTES.MAX_CHARS + 1)).success, false);
  env.assert.strictEqual(saveUserNote('a', 'x'.repeat(CONFIG.NOTES.MAX_CHARS)).success, true);
  CONFIG.NOTES.MAX_COUNT = 2;
  env.assert.strictEqual(saveUserNote('b', 'x').success, true);
  env.assert.strictEqual(saveUserNote('c', 'x').success, false);
  env.assert.strictEqual(saveUserNote('a', 'updated').success, true); // updating an existing note is still allowed
`);

t('doGet serves the review page for review links and the portal otherwise', `
  env.user = { email: 'x@corp.com' };
  const review = doGet({ parameter: { action: 'review', token: 'bad' } });
  env.assert.ok(review.html && review.html.includes('Invalid link'));
  const home = doGet({ parameter: {} });
  env.assert.strictEqual(home.template, 'Index');
  env.assert.strictEqual(home.title, CONFIG.PORTAL_TITLE);
  env.assert.strictEqual(env.framing, null);              // embedding off by default
  env.assert.strictEqual(doGet().template, 'Index');       // no event object at all
  CONFIG.WEB.ALLOW_EMBEDDING = true;
  doGet({});
  env.assert.strictEqual(env.framing, 'ALLOWALL');
`);

/* ---------- Setup: menu guard, onOpen, onEdit ---------- */

t('menu actions refuse to run outside the spreadsheet', `
  for (const fn of [createDocumentsTab, configureSubcategoryColumn, addImageColumn, ensureCodeColumns]) {
    env.assert.throws(() => fn(), /only available from the spreadsheet menu/);
  }
`);

t('onOpen builds the portal menu', `
  env.inSheet = true;
  onOpen();
  env.assert.strictEqual(env.menus.length, 1);
  env.assert.strictEqual(env.menus[0].name, CONFIG.PORTAL_TITLE);
  env.assert.strictEqual(env.menus[0].items.length, 7);
`);

t('createDocumentsTab builds the tab with the official headers', `
  env.inSheet = true;
  createDocumentsTab();
  const sheet = env.sheets.Documents;
  env.assert.deepStrictEqual(sheet.rows[0], getDocumentHeaders_());
  env.assert.ok(env.alerts[0].includes('ready'));
`);

t('configureSubcategoryColumn applies the dropdown only to Planning rows', `
  env.inSheet = true;
  configureSubcategoryColumn();
  const v = env.sheets.Dashboards.validations;
  const subCol = env.sheets.Dashboards.rows[0].indexOf('Subcategory') + 1;
  env.assert.ok(!v['2,' + subCol]);                 // Ops Panel (General Operations)
  env.assert.deepStrictEqual(v['3,' + subCol].list, ['Annual Goals']); // Goals 2026 (Planning)
  env.assert.ok(v['50,' + subCol]);                 // empty rows are pre-configured
`);

t('addImageColumn adds the column only when missing', `
  env.inSheet = true;
  addImageColumn();
  env.assert.ok(env.alerts[0].includes('already exists'));
  const head = env.sheets.Dashboards.rows[0];
  head.splice(head.indexOf('Image'), 1);
  addImageColumn();
  env.assert.strictEqual(head[head.length - 1], 'Image');
`);

t('ensureCodeColumns adds missing code-access headers', `
  env.inSheet = true;
  const head = env.sheets.Dashboards.rows[0];
  head.splice(head.indexOf('Code Access'), 1);
  ensureCodeColumns();
  env.assert.ok(head.includes('Code Access'));
`);

t('onEdit toggles the subcategory dropdown with the category', `
  const sheet = env.sheets.Dashboards;
  const catCol = sheet.rows[0].indexOf('Category') + 1;
  const subCol = sheet.rows[0].indexOf('Subcategory') + 1;
  const edit = (value) => { sheet.rows[1][catCol - 1] = value; onEdit({ range: sheet.getRange(2, catCol) }); };

  edit('Indicators & Planning');
  env.assert.deepStrictEqual(sheet.validations['2,' + subCol].list, ['Annual Goals']);

  sheet.rows[1][subCol - 1] = 'Annual Goals';
  edit('General Operations');
  env.assert.ok(!sheet.validations['2,' + subCol]);
  env.assert.strictEqual(sheet.rows[1][subCol - 1], '');

  onEdit({});            // events without a range must not throw
  onEdit(undefined);
`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
