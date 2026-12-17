// Minimal in-memory mock of the Apps Script services used by the portal
// (SpreadsheetApp, MailApp, LockService, ...), so the backend logic can be
// tested with plain Node: `node test/access.test.js`
const fs = require('fs');
const crypto = require('crypto');
const dir = require('path').join(__dirname, '..', 'src') + '/';
const sources = ['Config.gs', 'Utils.gs', 'Catalog.gs', 'Portal.gs', 'Setup.gs', 'Access.gs', 'Materials.gs', 'AssistantSources.gs', 'AssistantNative.gs', 'AssistantGemini.gs', 'Assistant.gs'].map(f => fs.readFileSync(dir + f, 'utf8')).join('\n');

class Range {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr: nr || 1, nc: nc || 1 }); }
  getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) row.push(this.sheet.get(this.r + i, this.c + j)); out.push(row); } return out; }
  getDisplayValues() { return this.getValues().map(row => row.map(v => v instanceof Date ? v.toISOString() : String(v === undefined || v === null ? '' : v))); }
  getDisplayValue() { return this.getDisplayValues()[0][0]; }
  getSheet() { return this.sheet; } getRow() { return this.r; } getColumn() { return this.c; }
  setValue(v) { this.sheet.set(this.r, this.c, v); return this; }
  setValues(vals) { vals.forEach((row, i) => row.forEach((v, j) => this.sheet.set(this.r + i, this.c + j, v))); return this; }
  clearContent() { this.sheet.set(this.r, this.c, ''); return this; }
  clear() { return this; }
  clearDataValidations() { delete this.sheet.validations[this.r + ',' + this.c]; return this; }
  setDataValidation(rule) { this.sheet.validations[this.r + ',' + this.c] = rule; return this; }
  setDataValidations(rules) { rules.forEach((row, i) => row.forEach((rule, j) => { const k = (this.r + i) + ',' + (this.c + j); if (rule) this.sheet.validations[k] = rule; else delete this.sheet.validations[k]; })); return this; }
  setNumberFormats() { return this; } setNumberFormat() { return this; } setBackground() { return this; } setFontColor() { return this; } setFontWeight() { return this; }
}
let sheetCounter = 0;
class Sheet {
  constructor(name, rows) { this.name = name; this.rows = rows || []; this.validations = {}; this.id = ++sheetCounter * 111; }
  getName() { return this.name; } getSheetId() { return this.id; }
  get(r, c) { const row = this.rows[r - 1]; return row && row[c - 1] !== undefined ? row[c - 1] : ''; }
  set(r, c, v) { while (this.rows.length < r) this.rows.push([]); const row = this.rows[r - 1]; while (row.length < c) row.push(''); row[c - 1] = v; }
  getLastRow() { return this.rows.length; }
  getLastColumn() { return this.rows.reduce((m, r) => Math.max(m, r.length), 0); }
  getDataRange() { return new Range(this, 1, 1, this.getLastRow(), this.getLastColumn()); }
  getRange(r, c, nr, nc) { return new Range(this, r, c, nr, nc); }
  deleteRow(r) { this.rows.splice(r - 1, 1); }
  insertColumnAfter(col) { this.rows.forEach(row => row.splice(col, 0, '')); }
  setFrozenRows() {} hideColumns() {} setColumnWidth() {} autoResizeColumns() {}
}

function makeEnv() {
  const env = { outbox: [], mailFails: false, user: { name: 'Req User', email: 'req@corp.com' } };
  const D = 'Title,Category,Subcategory,Type,Description,Link,Image,Source Sheet,Refresh,Maintainer,Status,Keywords,Code Link,Owner Email,Code Access'.split(',');
  const dash = [D];
  const mk = (t, cat, owner) => { const r = new Array(D.length).fill(''); r[0] = t; r[1] = cat; r[5] = 'https://docs.google.com/spreadsheets/d/ABC/edit'; r[9] = 'Owner Person'; r[12] = 'https://code.example/' + encodeURIComponent(t); r[13] = owner; dash.push(r); };
  mk('Ops Panel', 'General Operations', 'owner@corp.com');
  mk('Goals 2026', 'Indicators & Planning', 'owner@corp.com');
  for (let i = 1; i <= 12; i++) mk('Panel ' + i, 'General Operations', 'owner@corp.com');
  env.sheets = { Dashboards: new Sheet('Dashboards', dash) };
  env.ss = {
    getSheetByName: n => env.sheets[n] || null,
    insertSheet: n => (env.sheets[n] = new Sheet(n, [])),
    getOwner: () => ({ getEmail: () => 'sheetowner@corp.com' }),
    getUrl: () => 'https://docs.google.com/spreadsheets/d/MASTER/edit',
    getId: () => 'MASTER',
    getSheets: () => Object.keys(env.sheets).map(k => env.sheets[k])
  };
  env.scriptProps = {}; env.cache = {}; env.docs = {}; env.spreadsheets = {}; env.driveFiles = {};
  env.denied = new Set(); env.fetches = []; env.fetchResponses = []; env.reads = { docs: 0, sheets: 0 };
  env.promptText = ''; env.promptButton = 'OK';
  env.props = {}; env.alerts = []; env.menus = []; env.inSheet = false; env.framing = null;
  return env;
}

function build(env, testBody) {
  const pre = `
    const SpreadsheetApp = {
      getActiveSpreadsheet: () => env.ss,
      openById: (id) => {
        if (env.denied.has(id)) throw new Error('You do not have permission to access the requested document.');
        env.reads.sheets++;
        if (id === 'MASTER') return env.ss;
        if (env.spreadsheets[id]) return env.spreadsheets[id];
        throw new Error('Unexpected error while getting the method or property openById on object SpreadsheetApp.');
      },
      getUi: () => {
        if (!env.inSheet) throw new Error('Cannot call SpreadsheetApp.getUi() from this context.');
        return { ButtonSet: { OK_CANCEL: 'OK_CANCEL' }, Button: { OK: 'OK' }, prompt: () => ({ getSelectedButton: () => env.promptButton, getResponseText: () => env.promptText }), alert: (m) => env.alerts.push(m), createMenu: (name) => { const menu = { name, items: [] }; const b = { addItem(label, fn) { menu.items.push([label, fn]); return b; }, addSeparator() { return b; }, addToUi() { env.menus.push(menu); } }; return b; } };
      },
      newDataValidation: () => { const v = { list: null }; const b = { requireValueInList(l) { v.list = l; return b; }, setAllowInvalid() { return b; }, build() { return v; } }; return b; }
    };
    const LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
    const Utilities = {
      getUuid: () => crypto.randomUUID(),
      formatDate: (d) => d.toISOString(),
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, str) => Array.from(crypto.createHash(alg).update(String(str), 'utf8').digest()).map(b => b > 127 ? b - 256 : b)
    };
    const Session = { getScriptTimeZone: () => 'UTC', getActiveUser: () => ({ getEmail: () => env.user.email }) };
    const PropertiesService = { getScriptProperties: () => ({
      getProperty: (k) => (k in env.scriptProps ? env.scriptProps[k] : null),
      setProperty: (k, v) => { env.scriptProps[k] = String(v); },
      deleteProperty: (k) => { delete env.scriptProps[k]; }
    }), getUserProperties: () => ({
      getProperty: (k) => (k in env.props ? env.props[k] : null),
      setProperty: (k, v) => { env.props[k] = String(v); },
      deleteProperty: (k) => { delete env.props[k]; },
      getProperties: () => Object.assign({}, env.props)
    }) };
    const DocumentApp = { openById: (id) => {
      if (env.denied.has(id)) throw new Error('You do not have permission to access the requested document.');
      const d = env.docs[id]; if (!d) throw new Error('Document is missing (perhaps it was deleted, or you do not have read access?)');
      env.reads.docs++;
      return { getBody: () => ({ getText: () => d.text || '', getTables: () => [] }) };
    } };
    const MimeType = { GOOGLE_DOCS: 'application/vnd.google-apps.document', GOOGLE_SHEETS: 'application/vnd.google-apps.spreadsheet' };
    const DriveApp = { getFileById: (id) => {
      if (env.denied.has(id)) throw new Error('You do not have permission to access the requested file.');
      const f = env.driveFiles[id]; if (!f) throw new Error('File not found');
      return { getMimeType: () => f.mime, getBlob: () => ({ getDataAsString: () => f.text || '' }) };
    } };
    const CacheService = { getUserCache: () => ({
      get: (k) => (k in env.cache ? env.cache[k] : null),
      put: (k, v) => { env.cache[k] = v; }
    }) };
    const UrlFetchApp = { fetch: (url, opts) => {
      env.fetches.push({ url, opts });
      const r = env.fetchResponses.length ? env.fetchResponses.shift() : { code: 500, body: '{}' };
      return { getResponseCode: () => r.code, getContentText: () => r.body };
    } };
    const MailApp = { sendEmail: (m) => { if (env.mailFails) throw new Error('quota exceeded'); env.outbox.push(m); } };
    const ScriptApp = { getOAuthToken: () => 'oauth-token-123', getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/ABC/exec' }) };
    const HtmlService = {
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL' },
      createHtmlOutput: (html) => { const o = { html, setTitle(t) { o.title = t; return o; }, addMetaTag() { return o; } }; return o; },
      createTemplateFromFile: (name) => ({ evaluate: () => { const o = { template: name, setTitle(t) { o.title = t; return o; }, addMetaTag() { return o; }, setXFrameOptionsMode(m) { env.framing = m; return o; } }; return o; } })
    };
  `;
  return new Function('env', 'crypto', pre + sources + '\n' + testBody);
}
module.exports = { makeEnv, build, Sheet };
