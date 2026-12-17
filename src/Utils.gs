/**
 * Shared helpers used across the portal. No spreadsheet or UI access here,
 * so most of these are pure functions that are easy to unit test.
 */

/** Collapses whitespace and trims. Always returns a string. */
function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

/** Lowercases and strips accents, for forgiving text matching. */
function normalizeForSearch(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Escapes text before it is placed inside HTML (emails, response pages).
 * Anything that comes from a sheet or from a user must go through this.
 */
function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Parses numbers written in US ("1,234.56") or European/Brazilian
 * ("1.234,56") notation, ignoring currency symbols, spaces and "%".
 * Returns NaN when the value is not numeric.
 */
function parseLocaleNumber(value) {
  let s = String(value === null || value === undefined ? '' : value)
    .replace(/[^\d.,+-]/g, '');
  if (!s) return NaN;

  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');

  if (lastDot !== -1 && lastComma !== -1) {
    // Both separators present: the one that appears last is the decimal mark.
    s = lastComma > lastDot
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (lastComma !== -1) {
    // Only commas: "1,234" or "1,234,567" are thousands; "12,5" is a decimal.
    s = /^[-+]?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (lastDot !== -1) {
    // Only dots: "1.234.567" is thousands; "1.234" or "12.5" is a decimal.
    if ((s.match(/\./g) || []).length > 1) s = s.replace(/\./g, '');
  }

  return /^[-+]?\d+(\.\d+)?$/.test(s) ? parseFloat(s) : NaN;
}

/**
 * True only when the whole text is a number, optionally with a currency
 * symbol, a percent sign or a short currency code ("$1,250", "65.0%", "12 USD").
 * parseLocaleNumber() alone is too forgiving: it would turn the sentence
 * "up to 12 months, above 6" into the number 126.
 */
function isNumericText(value) {
  const text = String(value === null || value === undefined ? '' : value).trim();
  if (!text || text.length > 24) return false;
  const core = text
    .replace(/^\(?\s*(?:R\$|US\$|[$\u20AC\u00A3\u00A5])?\s*/, '')
    .replace(/\s*(?:%|USD|EUR|BRL|GBP)?\s*\)?$/i, '');
  return /^[-+]?\d[\d.,]*$/.test(core);
}

/** Small, stable 32-bit hash for building cache keys. */
function simpleHash(text) {
  let hash = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i++) {
    hash = ((hash << 5) - hash) + s.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

/** Extracts the file id from a Google Drive / Docs / Sheets URL. */
function extractGoogleId(url) {
  const s = String(url || '');
  const m = s.match(/\/d\/([a-zA-Z0-9_-]+)/) || s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m && m[1] ? m[1] : '';
}

/** Returns the tab name when a link uses the "internal:" prefix, else an empty string. */
function parseInternalLink(url) {
  const s = normalizeText(url);
  if (s.toLowerCase().indexOf(CONFIG.INTERNAL_LINK_PREFIX) !== 0) return '';
  return normalizeText(s.slice(CONFIG.INTERNAL_LINK_PREFIX.length));
}

/** Formats a date in the script time zone using the portal's date format. */
function formatTimestamp(date) {
  return Utilities.formatDate(
    date || new Date(),
    Session.getScriptTimeZone() || CONFIG.DEFAULT_TIMEZONE,
    CONFIG.DATE_FORMAT
  );
}

/**
 * True when an error means "the current user may not open this file".
 * Matches the messages Apps Script services throw for permission failures.
 */
function isPermissionError(err) {
  const msg = String(err && err.message ? err.message : err).toLowerCase();
  return msg.indexOf('permission') !== -1 ||
    msg.indexOf('do not have access') !== -1 ||
    msg.indexOf('access denied') !== -1 ||
    msg.indexOf('403') !== -1;
}

/** Recognizes well-known external BI platforms from a lowercase URL. */
function detectExternalPlatform(lowerUrl) {
  if (!lowerUrl) return '';
  if (lowerUrl.indexOf('lookerstudio.google.com') !== -1 || lowerUrl.indexOf('datastudio.google.com') !== -1) {
    return 'Looker Studio';
  }
  if (lowerUrl.indexOf('sites.google.com') !== -1) return 'Google Sites';
  if (lowerUrl.indexOf('powerbi.com') !== -1) return 'Power BI';
  return '';
}

/** Turns a Drive share link into a direct image URL usable in an <img> tag. */
function convertDriveImageLink(url) {
  const link = normalizeText(url);
  if (!link) return '';
  const id = extractGoogleId(link);
  return id ? 'https://lh3.googleusercontent.com/d/' + id : link;
}

/** Maps a Google Sheets edit link to its embeddable preview URL. */
function formatDashboardLink(url) {
  if (!url) return '#';
  if (url.indexOf('docs.google.com/spreadsheets') !== -1) {
    const gid = (url.match(/[#?&]gid=(\d+)/) || [])[1];
    const preview = url.replace(/\/edit(\?[^#]*)?(#.*)?$/i, '/preview2');
    return gid ? preview + '?gid=' + gid : preview;
  }
  return url;
}

/** Finds a column by header name (case and spacing insensitive). Returns -1 when missing. */
function findColumnIndex(headerRow, columnName) {
  const wanted = normalizeText(columnName).toLowerCase();
  for (let i = 0; i < headerRow.length; i++) {
    if (normalizeText(headerRow[i]).toLowerCase() === wanted) return i;
  }
  return -1;
}

/**
 * Neutralizes spreadsheet formula injection. A value that starts with
 * = + - or @ would be evaluated as a formula when written to a sheet, so
 * it is prefixed with an apostrophe to keep it as plain text.
 */
function sanitizeForSheet(value) {
  const text = normalizeText(value);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

/**
 * Template helper: <?!= include('Styles') ?> inlines another HTML file.
 * Lets the UI be split into Styles / Scripts files while Apps Script
 * still serves a single page.
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/**
 * True when the portal runs as the read-only public demo: either the
 * constant in Config.gs or the PORTAL_DEMO_MODE script property is set.
 */
function isDemoMode_() {
  if (CONFIG.DEPLOYMENT && CONFIG.DEPLOYMENT.DEMO_MODE) return true;
  try {
    return PropertiesService.getScriptProperties().getProperty(CONFIG.PROPS.DEMO_MODE) === 'true';
  } catch (e) {
    return false;
  }
}

/**
 * Guard for menu actions. Menu handlers must be public functions, which also
 * makes them callable from the web app. SpreadsheetApp.getUi() only works
 * when the code runs inside the spreadsheet, so calling it blocks any attempt
 * to trigger setup actions from the browser.
 */
function assertSpreadsheetContext_() {
  try {
    SpreadsheetApp.getUi();
  } catch (e) {
    throw new Error('This action is only available from the spreadsheet menu.');
  }
}

/** Shows a UI alert from the spreadsheet menu, or logs when run from the editor. */
function showNotice(message) {
  try {
    SpreadsheetApp.getUi().alert(message);
  } catch (e) {
    console.log(message);
  }
}
