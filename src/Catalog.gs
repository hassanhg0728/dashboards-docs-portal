/**
 * Catalog: reads the "Dashboards" and "Documents" tabs and builds the data
 * the front end renders, including what the signed-in user may do with each
 * dashboard's source code.
 *
 * Data contract with the front end (getPortalData):
 *   { success, message?, dashboards[], categories[], documents[],
 *     documentCategories[], user{}, notes{} }
 * Each item: id, title, documentType, isDocument, category, subcategory,
 *   description, link, originalLink, image, source, refresh, maintainer,
 *   status, tags, isOwner, codeAccessState, codeLink
 */

/* ----------------------------------------------------------------------------
   Normalization
   -------------------------------------------------------------------------- */

/** Maps spelling variants to the canonical category name. */
function normalizeCategory(value) {
  const text = normalizeText(value);
  if (!text) return CONFIG.DEFAULT_CATEGORY;
  return CONFIG.CATEGORY_ALIASES[text.toLowerCase()] || text;
}

/** Maps spelling variants to the canonical subcategory name. */
function normalizeSubcategory(value) {
  const text = normalizeText(value);
  if (!text) return '';
  return CONFIG.SUBCATEGORY_ALIASES[text.toLowerCase()] || text;
}

/** Categories that never show the "View / request code" buttons. */
function isCategoryWithoutCode(category) {
  const name = normalizeCategory(category).toLowerCase();
  return name === CONFIG.CATEGORIES.PLANNING.toLowerCase() ||
    name === CONFIG.SUBCATEGORY_ANNUAL_GOALS.toLowerCase();
}

/** Uses the "Type" column when filled, otherwise guesses from the URL. */
function detectDocumentType(columnValue, url) {
  const given = normalizeText(columnValue);
  if (given) return given;

  const link = String(url || '').toLowerCase();
  if (parseInternalLink(url)) return 'Google Sheets';
  if (link.indexOf('docs.google.com/document') !== -1) return 'Google Docs';
  if (link.indexOf('docs.google.com/spreadsheets') !== -1) return 'Google Sheets';
  if (link.indexOf('docs.google.com/presentation') !== -1) return 'Google Slides';
  if (link.indexOf('drive.google.com') !== -1) return 'Google Drive';
  return 'Document';
}

/** True for the portal's own tabs, which must never be exposed as content. */
function isReservedSheetName(name) {
  const wanted = normalizeText(name).toLowerCase();
  return Object.keys(CONFIG.SHEETS).some(function (key) {
    return CONFIG.SHEETS[key].toLowerCase() === wanted;
  });
}

/* ----------------------------------------------------------------------------
   Public API
   -------------------------------------------------------------------------- */

/**
 * Loads the whole portal for the current user: both catalogs, their
 * categories, the user profile and the user's private notes.
 */
function getPortalData() {
  const user = getUserProfile();
  const notes = getUserNotes();
  const email = normalizeText(user.email).toLowerCase();
  const fixedCategories = Object.keys(CONFIG.CATEGORIES).map(function (k) { return CONFIG.CATEGORIES[k]; });

  const failure = function (message) {
    return {
      success: false,
      message: message,
      dashboards: [],
      categories: fixedCategories.slice(),
      documents: [],
      documentCategories: fixedCategories.slice(),
      user: user,
      notes: notes
    };
  };

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const dashboardsSheet = ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
    if (!dashboardsSheet) {
      return failure('The "' + CONFIG.SHEETS.DASHBOARDS + '" tab was not found.');
    }

    const context = {
      ss: ss,
      userEmail: email,
      requestMap: getUserRequestMap_(ss, email)
    };

    const dashboards = readCatalogSheet_(dashboardsSheet, Object.assign({ isDocument: false, idOffset: 0 }, context));
    const documents = readCatalogSheet_(ss.getSheetByName(CONFIG.SHEETS.DOCUMENTS), Object.assign({ isDocument: true, idOffset: 100000 }, context));

    return {
      success: true,
      dashboards: dashboards.items,
      categories: dashboards.categories,
      documents: documents.items,
      documentCategories: documents.categories,
      user: user,
      notes: notes
    };
  } catch (error) {
    console.error('getPortalData failed:', error);
    return failure('Internal error while loading the portal: ' + error.message);
  }
}

/* ----------------------------------------------------------------------------
   Sheet reading (private)
   -------------------------------------------------------------------------- */

/**
 * Reads one catalog tab.
 * options: { isDocument, idOffset, ss, userEmail, requestMap }
 */
function readCatalogSheet_(sheet, options) {
  const isDocument = Boolean(options.isDocument);
  const categories = new Set(Object.keys(CONFIG.CATEGORIES).map(function (k) { return CONFIG.CATEGORIES[k]; }));
  const empty = function () { return { items: [], categories: Array.from(categories) }; };

  if (!sheet) return empty();
  const data = sheet.getDataRange().getDisplayValues();
  if (data.length <= 1) return empty();

  const col = buildColumnMap_(data[0], isDocument);
  if (col.title === -1 || col.link === -1) return empty();

  const C = CONFIG.COLUMNS;
  const cell = function (row, index) { return index !== -1 ? normalizeText(row[index]) : ''; };

  const items = data.slice(1)
    .filter(function (row) { return cell(row, col.title) !== '' && cell(row, col.link) !== ''; })
    .map(function (row, i) {
      const title = cell(row, col.title);
      const rawLink = cell(row, col.link);

      let category = cell(row, col.category)
        ? normalizeCategory(row[col.category])
        : (isDocument ? CONFIG.CATEGORIES.MANUALS : CONFIG.DEFAULT_CATEGORY);
      let subcategory = col.subcategory !== -1 ? normalizeSubcategory(row[col.subcategory]) : '';

      // "Annual Goals" always lives under Indicators & Planning.
      if (normalizeSubcategory(category) === CONFIG.SUBCATEGORY_ANNUAL_GOALS) {
        category = CONFIG.CATEGORIES.PLANNING;
        subcategory = CONFIG.SUBCATEGORY_ANNUAL_GOALS;
      }
      if (subcategory === CONFIG.SUBCATEGORY_ANNUAL_GOALS && category !== CONFIG.CATEGORIES.PLANNING) {
        subcategory = '';
      }
      categories.add(category);

      const documentType = isDocument ? detectDocumentType(cell(row, col.type), rawLink) : '';
      const openableLink = resolveOpenableLink_(options.ss, rawLink);
      const code = isDocument
        ? { isOwner: false, state: CONFIG.CODE_ACCESS_STATE.DISABLED, link: '' }
        : resolveCodeAccess_(row, col, category, title, options);

      return {
        id: options.idOffset + i + 1,
        title: title,
        documentType: documentType,
        isDocument: isDocument,
        category: category,
        subcategory: subcategory,
        description: cell(row, col.description),
        link: isDocument ? (openableLink || '#') : formatDashboardLink(openableLink),
        originalLink: rawLink,
        image: col.image !== -1 ? convertDriveImageLink(row[col.image]) : '',
        source: isDocument ? documentType : cell(row, col.sourceSheet),
        refresh: cell(row, col.refresh) || CONFIG.DEFAULT_REFRESH,
        maintainer: cell(row, col.maintainer),
        status: cell(row, col.status) || CONFIG.ITEM_STATUS.UP_TO_DATE,
        tags: cell(row, col.keywords),
        isOwner: code.isOwner,
        codeAccessState: code.state,
        codeLink: code.link
      };
    });

  return { items: items, categories: Array.from(categories) };
}

/** Finds every column once, by header name. Document tabs have no code columns. */
function buildColumnMap_(headerRow, isDocument) {
  const C = CONFIG.COLUMNS;
  const find = function (name) { return findColumnIndex(headerRow, name); };

  let image = find(C.IMAGE);
  if (image === -1) image = find('thumbnail');
  if (image === -1) image = find('cover');

  return {
    title: find(C.TITLE),
    type: find(C.TYPE),
    category: find(C.CATEGORY),
    subcategory: find(C.SUBCATEGORY),
    description: find(C.DESCRIPTION),
    link: find(C.LINK),
    image: image,
    sourceSheet: isDocument ? -1 : find(C.SOURCE_SHEET),
    refresh: find(C.REFRESH),
    maintainer: find(C.MAINTAINER),
    status: find(C.STATUS),
    keywords: find(C.KEYWORDS),
    codeLink: isDocument ? -1 : find(C.CODE_LINK),
    ownerEmail: isDocument ? -1 : find(C.OWNER_EMAIL),
    codeAccess: isDocument ? -1 : find(C.CODE_ACCESS)
  };
}

/**
 * Decides what the "View code" button does for the current user.
 * The code link is only returned when access is ALLOWED, so it never
 * reaches the browser of someone who should not see it.
 */
function resolveCodeAccess_(row, col, category, title, options) {
  const S = CONFIG.CODE_ACCESS_STATE;
  const R = CONFIG.REQUEST_STATUS;
  const cell = function (index) { return index !== -1 ? normalizeText(row[index]) : ''; };

  const userEmail = options.userEmail;
  const ownerEmail = cell(col.ownerEmail).toLowerCase();
  const isOwner = Boolean(userEmail && ownerEmail && userEmail === ownerEmail);

  if (isCategoryWithoutCode(category)) {
    return { isOwner: isOwner, state: S.DISABLED, link: '' };
  }

  const allowedList = String(col.codeAccess !== -1 ? row[col.codeAccess] || '' : '')
    .split(/[,;\s]+/)
    .map(function (e) { return e.trim().toLowerCase(); })
    .filter(Boolean);

  const requestStatus = (options.requestMap && options.requestMap[title.toLowerCase()]) || '';
  const isListed = Boolean(userEmail && allowedList.indexOf(userEmail) !== -1);
  const wasApproved = requestStatus === R.APPROVED.toLowerCase();

  if (isOwner || isListed || wasApproved) {
    return { isOwner: isOwner, state: S.ALLOWED, link: cell(col.codeLink) };
  }
  if (requestStatus === R.PENDING.toLowerCase()) {
    return { isOwner: isOwner, state: S.PENDING, link: '' };
  }
  return { isOwner: isOwner, state: S.NO_PERMISSION, link: '' };
}

/**
 * Turns the Link column into something a browser can open. "internal:Tab"
 * links point to a tab of this spreadsheet; anything else is used as is.
 */
function resolveOpenableLink_(ss, rawLink) {
  const tabName = parseInternalLink(rawLink);
  if (!tabName) return rawLink;
  if (!ss || isReservedSheetName(tabName)) return '';

  const tab = ss.getSheetByName(tabName);
  return tab ? ss.getUrl() + '#gid=' + tab.getSheetId() : '';
}
