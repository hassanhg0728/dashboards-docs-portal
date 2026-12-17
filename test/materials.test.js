// Tests for src/Materials.gs (registering items and changing their status).
// Run with: node test/materials.test.js
const { makeEnv, build } = require('./mockRuntime');
const assert = require('assert');
let passed = 0, failed = 0;

function t(name, body) {
  const env = makeEnv(); env.assert = assert;
  try { build(env, `(function(){ ${PRE}\n${body} })();`)(env, require('crypto')); console.log('PASS', name); passed++; }
  catch (e) { console.log('FAIL', name, '->', e.message); failed++; }
}

const PRE = `
  const Sheet = env.sheets.Dashboards.constructor;
  env.user = { email: 'jane.doe@corp.com' };
  const base = (extra) => Object.assign({ target: 'DASHBOARD', title: 'New Panel', link: 'https://lookerstudio.google.com/reporting/x',
    category: 'General Operations', maintainer: 'Jane Doe', status: 'Up to date', refresh: 'Daily' }, extra || {});
  const col = (sheet, name) => sheet.rows[0].indexOf(name);
  const cellOf = (sheet, rowIndex, name) => sheet.rows[rowIndex][col(sheet, name)];
  const rowCount = () => env.sheets.Dashboards.rows.length;
`;

t('registers a dashboard: every field lands in its column and the user becomes the owner', `
  const r = registerMaterial(base({ subcategory: '', description: 'Daily view', tags: 'ops, sla', image: 'https://drive.google.com/file/d/ABC/view',
    source: 'Data_Aging', codeLink: 'https://example.com/code', ownerEmail: '' }));
  env.assert.strictEqual(r.success, true);
  env.assert.strictEqual(r.target, 'DASHBOARD');
  const sheet = env.sheets.Dashboards;
  const i = sheet.rows.length - 1;
  env.assert.strictEqual(cellOf(sheet, i, 'Title'), 'New Panel');
  env.assert.strictEqual(cellOf(sheet, i, 'Link'), 'https://lookerstudio.google.com/reporting/x');
  env.assert.strictEqual(cellOf(sheet, i, 'Category'), 'General Operations');
  env.assert.strictEqual(cellOf(sheet, i, 'Maintainer'), 'Jane Doe');
  env.assert.strictEqual(cellOf(sheet, i, 'Source Sheet'), 'Data_Aging');
  env.assert.strictEqual(cellOf(sheet, i, 'Owner Email'), 'jane.doe@corp.com');
  env.assert.strictEqual(cellOf(sheet, i, 'Keywords'), 'ops, sla');
  const p = getPortalData().dashboards.find(d => d.title === 'New Panel');
  env.assert.strictEqual(p.isOwner, true);
  env.assert.strictEqual(p.codeAccessState, 'ALLOWED');
  env.assert.strictEqual(p.codeLink, 'https://example.com/code');
`);

t('values that look like formulas are stored as text', `
  registerMaterial(base({ title: '=HYPERLINK("http://evil","x")', maintainer: '+cmd|calc' }));
  const sheet = env.sheets.Dashboards; const i = sheet.rows.length - 1;
  env.assert.ok(cellOf(sheet, i, 'Title').startsWith("'="));
  env.assert.ok(cellOf(sheet, i, 'Maintainer').startsWith("'+"));
`);

t('invalid payloads are rejected and never reach the sheet', `
  const before = rowCount();
  const bad = [
    null, 'string', {},
    base({ title: '' }), base({ title: 'x'.repeat(121) }),
    base({ link: 'http://insecure.example.com' }), base({ link: 'javascript:alert(1)' }), base({ link: 'https://a b.com' }), base({ link: '' }),
    base({ category: 'Hacking' }), base({ subcategory: 'Other' }),
    base({ maintainer: '' }), base({ status: 'Archived' }), base({ refresh: 'hourly' }),
    base({ description: 'd'.repeat(501) }), base({ tags: 't'.repeat(201) }),
    base({ image: 'http://x.com/a.png' }), base({ codeLink: 'ftp://x.com' }), base({ ownerEmail: 'not-an-email' }),
    base({ source: 'Access Requests' }), base({ source: 'internal:Sample' }), base({ source: 'https://evil.com/sheet' }),
    base({ target: 'DOCUMENT', type: 'Spreadsheet-ish' })
  ];
  bad.forEach((p, n) => env.assert.strictEqual(registerMaterial(p).success, false, 'payload #' + n));
  env.assert.strictEqual(rowCount(), before);
  env.assert.ok(!env.sheets.Documents);
`);

t('duplicate titles are rejected, ignoring case', `
  env.assert.strictEqual(registerMaterial(base({ title: 'ops panel' })).success, false);
  env.assert.strictEqual(registerMaterial(base({ title: 'Fresh One' })).success, true);
  env.assert.strictEqual(registerMaterial(base({ title: 'FRESH ONE' })).success, false);
`);

t('subcategory is kept only under Indicators & Planning', `
  registerMaterial(base({ title: 'Goals A', category: 'Indicators & Planning', subcategory: 'Annual Goals' }));
  registerMaterial(base({ title: 'Ops B', category: 'General Operations', subcategory: 'Annual Goals' }));
  const sheet = env.sheets.Dashboards;
  const a = sheet.rows.find(r => r[0] === 'Goals A'); const b = sheet.rows.find(r => r[0] === 'Ops B');
  env.assert.strictEqual(a[col(sheet, 'Subcategory')], 'Annual Goals');
  env.assert.strictEqual(b[col(sheet, 'Subcategory')], '');
`);

t('missing optional columns are added to the tab', `
  env.sheets.Dashboards = new Sheet('Dashboards', [['Title', 'Link', 'Category'], ['Old', 'https://x.com', 'General']]);
  const r = registerMaterial(base({ image: 'https://example.com/i.png', ownerEmail: 'boss@corp.com' }));
  env.assert.strictEqual(r.success, true);
  const sheet = env.sheets.Dashboards;
  env.assert.ok(sheet.rows[0].includes('Image') && sheet.rows[0].includes('Owner Email') && sheet.rows[0].includes('Status'));
  const row = sheet.rows[sheet.rows.length - 1];
  env.assert.strictEqual(row[col(sheet, 'Owner Email')], 'boss@corp.com');
  env.assert.strictEqual(row[col(sheet, 'Title')], 'New Panel');
  env.assert.strictEqual(sheet.rows[1].length >= 3, true);        // existing rows untouched
`);

t('a tab without Title and Link columns is refused', `
  env.sheets.Dashboards = new Sheet('Dashboards', [['Name', 'URL'], ['a', 'b']]);
  const r = registerMaterial(base());
  env.assert.strictEqual(r.success, false);
  env.assert.ok(r.message.includes('Title'));
  env.assert.strictEqual(env.sheets.Dashboards.rows.length, 2);
`);

t('documents: the tab is created on demand, the type is detected, dashboard-only fields are ignored', `
  const r = registerMaterial({ target: 'DOCUMENT', title: 'Runbook', link: 'https://docs.google.com/document/d/ABC/edit', category: 'Manuals & Processes',
    maintainer: 'Compliance Team', ownerEmail: 'x@corp.com', codeLink: 'https://example.com/c', source: 'Data_Aging' });
  env.assert.strictEqual(r.success, true);
  env.assert.strictEqual(r.target, 'DOCUMENT');
  const sheet = env.sheets.Documents;
  env.assert.ok(sheet);
  env.assert.deepStrictEqual(sheet.rows[0], getDocumentHeaders_());
  const row = sheet.rows[1];
  env.assert.strictEqual(row[col(sheet, 'Type')], 'Google Docs');
  env.assert.strictEqual(row[col(sheet, 'Category')], 'Manuals & Processes');
  env.assert.ok(!sheet.rows[0].includes('Owner Email') && !sheet.rows[0].includes('Code Link'));
  const docs = getPortalData().documents;
  env.assert.strictEqual(docs[0].title, 'Runbook');
`);

t('demo mode refuses both writes', `
  CONFIG.DEPLOYMENT.DEMO_MODE = true;
  env.assert.strictEqual(registerMaterial(base()).success, false);
  env.assert.strictEqual(updateMaterialStatus({ title: 'Ops Panel', newStatus: 'Under review' }).success, false);
  env.assert.strictEqual(rowCount(), 15);
`);

t('a spreadsheet permission error becomes a friendly message', `
  const sheet = env.sheets.Dashboards;
  const original = sheet.getRange.bind(sheet);
  sheet.getRange = (...args) => { const range = original(...args); range.setValues = () => { throw new Error('You do not have permission to edit this document.'); }; return range; };
  const r = registerMaterial(base());
  env.assert.strictEqual(r.success, false);
  env.assert.strictEqual(r.message, 'You do not have permission to edit the catalog spreadsheet.');
`);

t('status change: only the owner email may flip it', `
  env.user = { email: 'owner@corp.com' };
  let r = updateMaterialStatus({ title: 'Ops Panel', newStatus: 'under review', isDocument: false });
  env.assert.strictEqual(r.success, true);
  env.assert.strictEqual(r.newStatus, 'Under review');
  env.assert.strictEqual(cellOf(env.sheets.Dashboards, 1, 'Status'), 'Under review');

  env.user = { email: 'mallory@corp.com' };
  r = updateMaterialStatus({ title: 'Ops Panel', newStatus: 'Up to date' });
  env.assert.strictEqual(r.success, false);
  env.assert.strictEqual(cellOf(env.sheets.Dashboards, 1, 'Status'), 'Under review');

  env.user = { email: 'owner@corp.com' };
  env.assert.strictEqual(updateMaterialStatus({ title: 'Ops Panel', newStatus: 'Archived' }).success, false);
  env.assert.strictEqual(updateMaterialStatus({ title: 'Nope', newStatus: 'Up to date' }).success, false);
  env.assert.strictEqual(updateMaterialStatus({ title: '', newStatus: 'Up to date' }).success, false);
  env.assert.strictEqual(updateMaterialStatus(null).success, false);
  env.user = { email: '' };
  env.assert.strictEqual(updateMaterialStatus({ title: 'Ops Panel', newStatus: 'Up to date' }).success, false);
`);

t('a matching maintainer name is not enough when the dashboard has an owner email', `
  env.sheets.Dashboards.rows[1][col(env.sheets.Dashboards, 'Maintainer')] = 'Jane Doe';
  env.user = { email: 'jane.doe@corp.com' };                          // owner is owner@corp.com
  env.assert.strictEqual(updateMaterialStatus({ title: 'Ops Panel', newStatus: 'Under review' }).success, false);
`);

t('documents and ownerless items fall back to the maintainer name', `
  env.sheets.Documents = new Sheet('Documents', [['Title', 'Link', 'Maintainer', 'Status'], ['Guide', 'https://x.com', 'Jane Doe - Compliance', 'Up to date']]);
  let r = updateMaterialStatus({ title: 'Guide', newStatus: 'Under review', isDocument: true });
  env.assert.strictEqual(r.success, true);
  env.assert.strictEqual(env.sheets.Documents.rows[1][3], 'Under review');
  env.user = { email: 'bob.smith@corp.com' };
  env.assert.strictEqual(updateMaterialStatus({ title: 'Guide', newStatus: 'Up to date', isDocument: true }).success, false);
  env.assert.strictEqual(env.sheets.Documents.rows[1][3], 'Under review');
`);

t('maintainer matching rules', `
  const jane = { name: 'Jane Doe', shortName: 'Jane Doe', email: 'jane.doe@corp.com' };
  env.assert.strictEqual(userMatchesMaintainer_('Jane Doe', jane), true);
  env.assert.strictEqual(userMatchesMaintainer_('Doe, Jane (Analytics)', jane), true);   // both email parts present
  env.assert.strictEqual(userMatchesMaintainer_('Jane Smith', jane), false);
  env.assert.strictEqual(userMatchesMaintainer_('', jane), false);
  const single = { name: 'Bob', shortName: 'Bob', email: 'bob@corp.com' };
  env.assert.strictEqual(userMatchesMaintainer_('Bobby Tables', single), true);          // full-name containment
  env.assert.strictEqual(userMatchesMaintainer_('Alice', single), false);
  const guest = { name: 'Colleague', shortName: 'Colleague', email: '' };
  env.assert.strictEqual(userMatchesMaintainer_('Colleague Support Team', guest), false); // placeholder name never matches
  env.assert.strictEqual(canManageItem_('', 'Jane Doe', guest), false);
`);

t('https-only URL check', `
  for (const ok of ['https://a.com', 'https://drive.google.com/file/d/1/view?usp=sharing']) env.assert.strictEqual(isHttpsUrl_(ok), true, ok);
  for (const no of ['http://a.com', 'javascript:alert(1)', 'data:text/html,x', 'https://a b.com', 'https://a.com"onload=x', '', null, 'ftp://a.com']) env.assert.strictEqual(isHttpsUrl_(no), false, String(no));
`);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
