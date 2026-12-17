/**
 * Writes to the catalog from the web UI: registering a new dashboard or
 * document, and flipping an item between "Up to date" and "Under review".
 *
 * Both functions are callable from the browser, so nothing the client sends is
 * trusted: every field is validated and length-capped, URLs must be https,
 * values are written as plain text (no formula injection) and the spreadsheet
 * is only touched under a lock. In the corporate deployment ("Execute as: user
 * accessing") the writes also need the user to have edit access to the
 * spreadsheet, which is an additional gate.
 */

/**
 * Registers a new dashboard or document.
 * payload: { target, title, link, category, subcategory, type, maintainer,
 *            status, refresh, source, tags, image, ownerEmail, codeLink,
 *            description }
 * Returns { success, message, target }.
 */
function registerMaterial(payload) {
  if (isDemoMode_()) return fail_(CONFIG.DEPLOYMENT.READ_ONLY_MESSAGE);

  try {
    const user = getUserProfile();
    const checked = validateMaterialPayload_(payload, user);
    if (!checked.ok) return fail_(checked.message);
    const item = checked.value;

    const isDocument = item.target === CONFIG.MATERIAL.TARGET.DOCUMENT;
    const tabName = isDocument ? CONFIG.SHEETS.DOCUMENTS : CONFIG.SHEETS.DASHBOARDS;

    return withLock_(function () {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = isDocument ? ensureDocumentsSheet_() : ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
      if (!sheet) return fail_('The "' + tabName + '" tab was not found.');

      const C = CONFIG.COLUMNS;
      const values = {};
      values[C.TITLE] = item.title;
      values[C.CATEGORY] = item.category;
      values[C.SUBCATEGORY] = item.subcategory;
      values[C.DESCRIPTION] = item.description;
      values[C.LINK] = item.link;
      values[C.IMAGE] = item.image;
      values[C.REFRESH] = item.refresh;
      values[C.MAINTAINER] = item.maintainer;
      values[C.STATUS] = item.status;
      values[C.KEYWORDS] = item.tags;
      if (isDocument) {
        values[C.TYPE] = item.type || detectDocumentType('', item.link);
      } else {
        values[C.SOURCE_SHEET] = item.source;
        values[C.CODE_LINK] = item.codeLink;
        values[C.OWNER_EMAIL] = item.ownerEmail;
      }

      // The tab must already have Title and Link; optional columns are added when needed.
      const existing = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getDisplayValues()[0];
      if (findColumnIndex(existing, C.TITLE) === -1 || findColumnIndex(existing, C.LINK) === -1) {
        return fail_('The "' + tabName + '" tab needs "' + C.TITLE + '" and "' + C.LINK + '" columns.');
      }

      if (catalogTitleExists_(sheet, item.title)) {
        return fail_('"' + item.title + '" is already registered in the "' + tabName + '" tab.');
      }

      const needed = Object.keys(values).filter(function (name) {
        return values[name] !== '' || name === C.CATEGORY || name === C.STATUS;
      });
      const headers = ensureColumns_(sheet, needed);

      const row = sheet.getLastRow() + 1;
      const rowValues = headers.map(function (header) {
        const key = Object.keys(values).find(function (name) {
          return normalizeText(name).toLowerCase() === normalizeText(header).toLowerCase();
        });
        return key ? sanitizeForSheet(values[key]) : '';
      });

      const range = sheet.getRange(row, 1, 1, headers.length);
      range.setNumberFormat('@');   // plain text: nothing typed here can become a formula
      range.setValues([rowValues]);

      return {
        success: true,
        target: item.target,
        message: 'Registered "' + item.title + '" in the "' + tabName + '" tab.'
      };
    });
  } catch (error) {
    console.error('registerMaterial failed:', error);
    if (isPermissionError(error)) {
      return fail_('You do not have permission to edit the catalog spreadsheet.');
    }
    return fail_('Could not register the item: ' + error.message);
  }
}

/**
 * Switches an item between "Up to date" and "Under review".
 * request: { title, newStatus, isDocument }. Returns { success, newStatus, message }.
 * Only the item's owner (or, when no owner email exists, its named maintainer) may do it.
 */
function updateMaterialStatus(request) {
  if (isDemoMode_()) return fail_(CONFIG.DEPLOYMENT.READ_ONLY_MESSAGE);

  try {
    const title = normalizeText(request && request.title);
    const wanted = normalizeText(request && request.newStatus).toLowerCase();
    const allowed = Object.keys(CONFIG.ITEM_STATUS).map(function (k) { return CONFIG.ITEM_STATUS[k]; });
    const newStatus = allowed.find(function (v) { return v.toLowerCase() === wanted; });
    if (!title || !newStatus) return fail_('Invalid status change request.');

    const user = getUserProfile();
    if (!normalizeText(user.email)) return fail_('We could not identify your account.');

    const isDocument = Boolean(request.isDocument);
    const tabName = isDocument ? CONFIG.SHEETS.DOCUMENTS : CONFIG.SHEETS.DASHBOARDS;

    return withLock_(function () {
      const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
      const found = sheet ? findCatalogRow_(sheet, title) : null;
      if (!found) return fail_('Item not found in the "' + tabName + '" tab.');

      const C = CONFIG.COLUMNS;
      const cell = function (name) {
        const i = findColumnIndex(found.headers, name);
        return i === -1 ? '' : normalizeText(found.values[i]);
      };

      if (!canManageItem_(cell(C.OWNER_EMAIL), cell(C.MAINTAINER), user)) {
        return fail_('Only the owner of this item can change its status.');
      }

      const headers = ensureColumns_(sheet, [C.STATUS]);
      const statusColumn = findColumnIndex(headers, C.STATUS) + 1;
      const target = sheet.getRange(found.rowNumber, statusColumn);
      target.setNumberFormat('@');
      target.setValue(newStatus);

      return { success: true, newStatus: newStatus, message: 'Status updated to "' + newStatus + '".' };
    });
  } catch (error) {
    console.error('updateMaterialStatus failed:', error);
    if (isPermissionError(error)) {
      return fail_('You do not have permission to edit the catalog spreadsheet.');
    }
    return fail_('Could not update the status: ' + error.message);
  }
}

/* ----------------------------------------------------------------------------
   Validation and permissions (pure functions where possible)
   -------------------------------------------------------------------------- */

/**
 * Validates and normalizes a registration payload.
 * Returns { ok: true, value } or { ok: false, message }.
 */
function validateMaterialPayload_(payload, user) {
  if (!payload || typeof payload !== 'object') return invalid_('Empty request.');

  const M = CONFIG.MATERIAL;
  const text = function (value, max) { return normalizeText(value).slice(0, max + 1); };
  const tooLong = function (value, max) { return value.length > max; };

  const target = String(payload.target || '').toUpperCase() === M.TARGET.DOCUMENT ? M.TARGET.DOCUMENT : M.TARGET.DASHBOARD;
  const isDocument = target === M.TARGET.DOCUMENT;

  const title = text(payload.title, M.MAX_TITLE);
  if (!title) return invalid_('Enter a title.');
  if (tooLong(title, M.MAX_TITLE)) return invalid_('The title is limited to ' + M.MAX_TITLE + ' characters.');

  const link = text(payload.link, M.MAX_URL);
  if (!isHttpsUrl_(link)) return invalid_('The link must be a valid https:// address.');
  if (tooLong(link, M.MAX_URL)) return invalid_('The link is too long.');

  const categories = Object.keys(CONFIG.CATEGORIES).map(function (k) { return CONFIG.CATEGORIES[k]; });
  const category = normalizeCategory(payload.category || categories[0]);
  if (categories.indexOf(category) === -1) return invalid_('Choose one of the available categories.');

  const subcategory = normalizeSubcategory(payload.subcategory);
  if (subcategory && subcategory !== CONFIG.SUBCATEGORY_ANNUAL_GOALS) return invalid_('Unknown subcategory.');

  const maintainer = text(payload.maintainer, M.MAX_NAME);
  if (!maintainer) return invalid_('Enter who is responsible for this item.');
  if (tooLong(maintainer, M.MAX_NAME)) return invalid_('The responsible name is too long.');

  const statuses = Object.keys(CONFIG.ITEM_STATUS).map(function (k) { return CONFIG.ITEM_STATUS[k]; });
  const status = payload.status ? statuses.find(function (v) { return v.toLowerCase() === normalizeText(payload.status).toLowerCase(); }) : statuses[0];
  if (!status) return invalid_('Unknown status.');

  const refreshInput = normalizeText(payload.refresh);
  const refresh = refreshInput
    ? M.REFRESH_OPTIONS.find(function (v) { return v.toLowerCase() === refreshInput.toLowerCase(); })
    : CONFIG.DEFAULT_REFRESH;
  if (!refresh) return invalid_('Unknown refresh frequency.');

  const description = text(payload.description, M.MAX_DESCRIPTION);
  if (tooLong(description, M.MAX_DESCRIPTION)) return invalid_('The description is limited to ' + M.MAX_DESCRIPTION + ' characters.');
  const tags = text(payload.tags, M.MAX_TAGS);
  if (tooLong(tags, M.MAX_TAGS)) return invalid_('Keywords are limited to ' + M.MAX_TAGS + ' characters.');

  const image = text(payload.image, M.MAX_URL);
  if (image && (!isHttpsUrl_(image) || tooLong(image, M.MAX_URL))) return invalid_('The image must be an https:// link.');

  let type = '';
  let source = '';
  let codeLink = '';
  let ownerEmail = '';

  if (isDocument) {
    type = normalizeText(payload.type);
    if (type) {
      type = M.DOCUMENT_TYPES.find(function (v) { return v.toLowerCase() === type.toLowerCase(); }) || '';
      if (!type) return invalid_('Unknown document type.');
    }
  } else {
    source = text(payload.source, M.MAX_URL);
    if (tooLong(source, M.MAX_URL)) return invalid_('The data source is too long.');
    if (/^https?:\/\//i.test(source)) {
      if (!isHttpsUrl_(source) || source.toLowerCase().indexOf('docs.google.com/spreadsheets') === -1) {
        return invalid_('The data source must be a Google Sheets link or the name of a tab.');
      }
    } else if (source && (isReservedSheetName(source) || parseInternalLink(source))) {
      return invalid_('That tab cannot be used as a data source.');
    }

    codeLink = text(payload.codeLink, M.MAX_URL);
    if (codeLink && (!isHttpsUrl_(codeLink) || tooLong(codeLink, M.MAX_URL))) return invalid_('The code link must be an https:// address.');

    ownerEmail = normalizeText(payload.ownerEmail).toLowerCase() || normalizeText(user && user.email).toLowerCase();
    if (ownerEmail && !EMAIL_PATTERN_.test(ownerEmail)) return invalid_('The owner email is not valid.');
  }

  return {
    ok: true,
    value: {
      target: target,
      title: title,
      link: link,
      category: category,
      subcategory: category === CONFIG.CATEGORIES.PLANNING ? subcategory : '',
      type: type,
      maintainer: maintainer,
      status: status,
      refresh: refresh,
      description: description,
      tags: tags,
      image: image,
      source: source,
      codeLink: codeLink,
      ownerEmail: ownerEmail
    }
  };
}

function invalid_(message) {
  return { ok: false, message: message };
}

/** Only https:// addresses without spaces are accepted (blocks javascript:, data:, http: and so on). */
function isHttpsUrl_(value) {
  return /^https:\/\/[^\s<>"']+$/i.test(String(value || ''));
}

/**
 * Who may change an item. When the catalog names an owner email only that
 * account may; otherwise (documents, or dashboards without an owner) the user
 * must match the named maintainer.
 */
function canManageItem_(ownerEmail, maintainer, user) {
  const email = normalizeText(user && user.email).toLowerCase();
  if (!email) return false;

  const owner = normalizeText(ownerEmail).toLowerCase();
  if (owner) return owner === email;
  return userMatchesMaintainer_(maintainer, user);
}

/**
 * Same rule the front end uses to highlight "my" items: the maintainer text
 * contains the user's full or short name, or every part of the email prefix
 * (at least two parts, such as jane.doe).
 */
function userMatchesMaintainer_(maintainer, user) {
  const maintainerText = normalizeForSearch(maintainer);
  if (!maintainerText || !user) return false;

  const full = normalizeForSearch(user.name);
  const short = normalizeForSearch(user.shortName);
  if (full && full !== normalizeForSearch(CONFIG.DEFAULT_USER.name) && maintainerText.indexOf(full) !== -1) return true;
  if (short && short !== normalizeForSearch(CONFIG.DEFAULT_USER.shortName) && maintainerText.indexOf(short) !== -1) return true;

  const prefix = normalizeText(user.email).split('@')[0];
  const tokens = prefix.split(/[._-]+/).map(normalizeForSearch).filter(function (t) { return t.length >= 2; });
  return tokens.length >= 2 && tokens.every(function (t) { return maintainerText.indexOf(t) !== -1; });
}

/* ----------------------------------------------------------------------------
   Sheet helpers (private)
   -------------------------------------------------------------------------- */

/** True when a row with this title (case-insensitive) already exists. */
function catalogTitleExists_(sheet, title) {
  const found = findCatalogRow_(sheet, title);
  return Boolean(found);
}

/** Finds a catalog row by exact title (case-insensitive). Returns { rowNumber, headers, values } or null. */
function findCatalogRow_(sheet, title) {
  if (!sheet || sheet.getLastRow() < 2) return null;

  const data = sheet.getDataRange().getDisplayValues();
  const titleColumn = findColumnIndex(data[0], CONFIG.COLUMNS.TITLE);
  if (titleColumn === -1) return null;

  const wanted = normalizeText(title).toLowerCase();
  for (let i = 1; i < data.length; i++) {
    if (normalizeText(data[i][titleColumn]).toLowerCase() === wanted) {
      return { rowNumber: i + 1, headers: data[0], values: data[i] };
    }
  }
  return null;
}

/** Adds any missing header at the end of the tab and returns the up-to-date header row. */
function ensureColumns_(sheet, names) {
  const lastColumn = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0];

  names.forEach(function (name) {
    if (findColumnIndex(headers, name) !== -1) return;
    headers.push(name);
    sheet.getRange(1, headers.length)
      .setValue(name)
      .setBackground(CONFIG.STYLE.HEADER_DARK)
      .setFontColor(CONFIG.STYLE.HEADER_TEXT)
      .setFontWeight('bold');
  });
  return headers;
}
