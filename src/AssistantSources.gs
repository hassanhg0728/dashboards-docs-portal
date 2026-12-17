/**
 * AI assistant knowledge base.
 *
 * For every catalog item the signed-in user can see, this module tries to
 * read the underlying Doc / Sheet / tab. In the corporate deployment
 * ("Execute as: user accessing the web app") each read runs with the visitor's
 * own permissions, so a file the user cannot open yields NO_PERMISSION and
 * the assistant never sees its content.
 *
 * Extraction result shape:
 *   { accessStatus, platform, accessNote?, text, numericTables[] }
 * where accessStatus is one of CONFIG.SOURCE_ACCESS.
 */

/**
 * Builds the user's knowledge base for one portal mode.
 * Returns { mode, sources[], summary{ total, accessible, external, restricted } }.
 */
function collectKnowledgeBase_(mode, user) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const isDocument = mode === CONFIG.PORTAL_MODE.DOCUMENTS;
  const email = normalizeText(user.email).toLowerCase();

  const sheet = ss.getSheetByName(isDocument ? CONFIG.SHEETS.DOCUMENTS : CONFIG.SHEETS.DASHBOARDS);
  const catalog = readCatalogSheet_(sheet, {
    isDocument: isDocument,
    idOffset: isDocument ? 100000 : 0,
    ss: ss,
    userEmail: email,
    requestMap: getUserRequestMap_(ss, email)
  });

  const cache = CacheService.getUserCache(); // per-user: one person's content is never served to another
  const cacheVersion = PropertiesService.getScriptProperties().getProperty(CONFIG.PROPS.CACHE_VERSION) || '1';
  const S = CONFIG.SOURCE_ACCESS;
  const counts = {};
  counts[S.ACCESSIBLE] = 0;
  counts[S.EXTERNAL] = 0;
  counts[S.NO_PERMISSION] = 0;

  const sources = catalog.items.map(function (item) {
    const cacheKey = 'assistant_v' + cacheVersion + '_' + mode + '_' + item.id + '_' +
      Math.abs(simpleHash(item.originalLink + '|' + item.source));

    let extraction = readCached_(cache, cacheKey);
    if (!extraction) {
      extraction = extractItemContent_(ss, item, isDocument);
      writeCached_(cache, cacheKey, extraction);
    }

    counts[extraction.accessStatus] = (counts[extraction.accessStatus] || 0) + 1;

    return {
      id: item.id,
      title: item.title,
      category: item.category,
      subcategory: item.subcategory,
      documentType: item.documentType,
      description: item.description,
      maintainer: item.maintainer,
      refresh: item.refresh,
      status: item.status,
      tags: item.tags,
      source: item.source,
      link: item.originalLink,
      accessStatus: extraction.accessStatus,
      platform: extraction.platform,
      accessNote: extraction.accessNote || '',
      text: extraction.text || '',
      numericTables: extraction.numericTables || []
    };
  });

  return {
    mode: mode,
    sources: sources,
    summary: {
      total: sources.length,
      accessible: counts[S.ACCESSIBLE],
      external: counts[S.EXTERNAL],
      restricted: counts[S.NO_PERMISSION]
    }
  };
}

/**
 * Reads the content behind one catalog item, in this order:
 *  1. "internal:Tab" links (sample data inside this spreadsheet)
 *  2. Google Docs / Sheets links
 *  3. the "Source Sheet" column (a Sheets URL or a tab of this spreadsheet)
 *  4. other Drive files
 *  5. anything else is external (Looker Studio, Sites, Power BI...)
 * In demo mode only step 1 and the internal-tab part of step 3 run, because
 * every read would otherwise use the owner's permissions.
 */
function extractItemContent_(ss, item, isDocument) {
  // The catalog's "link" is the openable URL; the raw cell value is what tells "internal:" links apart.
  const link = normalizeText(item.originalLink || item.link);
  const lowerLink = link.toLowerCase();
  const demo = isDemoMode_();

  // 1. Internal sample tab used as the item's content
  const internalTab = parseInternalLink(link);
  if (internalTab) return readInternalTab_(ss, internalTab);

  if (demo) {
    const demoSource = isDocument ? '' : normalizeText(item.source);
    if (demoSource && !extractGoogleId(demoSource) && ss.getSheetByName(demoSource)) {
      return readInternalTab_(ss, demoSource);
    }
    return externalResult_(detectExternalPlatform(lowerLink) || 'External platform');
  }

  // 2. Google Docs / Sheets
  const linkId = extractGoogleId(link);
  if (lowerLink.indexOf('docs.google.com/document') !== -1 && linkId) return readGoogleDoc_(linkId);
  if (lowerLink.indexOf('docs.google.com/spreadsheets') !== -1 && linkId) return readGoogleSheet_(linkId);

  // 3. Source Sheet (dashboards only)
  if (!isDocument && item.source) {
    const source = normalizeText(item.source);
    const sourceId = extractGoogleId(source);

    if (source.toLowerCase().indexOf('docs.google.com/spreadsheets') !== -1 && sourceId) {
      const result = readGoogleSheet_(sourceId);
      if (result.accessStatus === CONFIG.SOURCE_ACCESS.ACCESSIBLE) {
        const mainPlatform = detectExternalPlatform(lowerLink);
        result.platform = mainPlatform ? mainPlatform + ' + Google Sheets' : 'Google Sheets (source)';
        result.accessNote = mainPlatform
          ? 'Viewed in ' + mainPlatform + '; the data was read from the source Google Sheet.'
          : 'The data was read from the source sheet.';
      }
      return result;
    }

    if (ss.getSheetByName(source)) return readInternalTab_(ss, source);
  }

  // 4. Other Drive files
  if (lowerLink.indexOf('drive.google.com') !== -1 && linkId) {
    const driveResult = readDriveFile_(linkId);
    if (driveResult) return driveResult;
  }

  // 5. External platform
  return externalResult_(detectExternalPlatform(lowerLink) || 'External platform');
}

/* ----------------------------------------------------------------------------
   Readers (each returns an extraction result, never throws)
   -------------------------------------------------------------------------- */

/** Reads a tab of this spreadsheet. The portal's own tabs are never readable. */
function readInternalTab_(ss, tabName) {
  if (isReservedSheetName(tabName)) {
    return {
      accessStatus: CONFIG.SOURCE_ACCESS.NO_PERMISSION,
      platform: 'Portal',
      accessNote: 'This tab belongs to the portal itself and cannot be used as a source.',
      text: '',
      numericTables: []
    };
  }

  try {
    const tab = ss.getSheetByName(tabName);
    if (!tab) return externalResult_('Google Sheets', 'The referenced tab was not found.');
    return extractSpreadsheetData_(ss, tabName);
  } catch (err) {
    return failedRead_(err, 'Google Sheets', 'spreadsheet');
  }
}

function readGoogleDoc_(docId) {
  try {
    const body = DocumentApp.openById(docId).getBody();
    const L = CONFIG.READ_LIMITS;
    const parts = [];

    const flowing = body.getText() || '';
    if (flowing.trim()) parts.push(flowing.trim());

    const tables = body.getTables();
    for (let t = 0; t < Math.min(tables.length, L.DOC_TABLES); t++) {
      const table = tables[t];
      const lines = [];
      for (let r = 0; r < Math.min(table.getNumRows(), L.DOC_TABLE_ROWS); r++) {
        const row = table.getRow(r);
        const cells = [];
        for (let c = 0; c < row.getNumCells(); c++) cells.push(normalizeText(row.getCell(c).getText()));
        lines.push(cells.join(' | '));
      }
      if (lines.length > 0) parts.push('[Table ' + (t + 1) + ']\n' + lines.join('\n'));
    }

    return {
      accessStatus: CONFIG.SOURCE_ACCESS.ACCESSIBLE,
      platform: 'Google Docs',
      text: parts.join('\n\n').slice(0, L.TEXT_CHARS),
      numericTables: []
    };
  } catch (err) {
    return failedRead_(err, 'Google Docs', 'document');
  }
}

function readGoogleSheet_(sheetId) {
  try {
    return extractSpreadsheetData_(SpreadsheetApp.openById(sheetId), null);
  } catch (err) {
    return failedRead_(err, 'Google Sheets', 'spreadsheet');
  }
}

/** Reads a Drive file when it is a Doc, a Sheet or plain text. Returns null to fall through to "external". */
function readDriveFile_(fileId) {
  try {
    const file = DriveApp.getFileById(fileId);
    const mime = file.getMimeType();

    if (mime === MimeType.GOOGLE_DOCS) return readGoogleDoc_(fileId);
    if (mime === MimeType.GOOGLE_SHEETS) return readGoogleSheet_(fileId);
    if (mime === 'text/plain' || mime === 'text/csv') {
      return {
        accessStatus: CONFIG.SOURCE_ACCESS.ACCESSIBLE,
        platform: 'Google Drive (text)',
        text: file.getBlob().getDataAsString('UTF-8').slice(0, CONFIG.READ_LIMITS.TEXT_CHARS),
        numericTables: []
      };
    }
    return externalResult_(
      'Google Drive file',
      'Binary or visual file with no direct text reading. Only the catalog metadata is available.'
    );
  } catch (err) {
    if (isPermissionError(err)) return failedRead_(err, 'Google Drive', 'file');
    return null;
  }
}

/**
 * Text and numeric series from a Spreadsheet the user can open.
 * With tabName only that tab is read, otherwise the first few tabs.
 */
function extractSpreadsheetData_(targetSs, tabName) {
  const L = CONFIG.READ_LIMITS;
  const tabs = tabName
    ? [targetSs.getSheetByName(tabName)].filter(Boolean)
    : targetSs.getSheets().filter(function (tab) { return !isReservedSheetName(tab.getName()); }).slice(0, L.SHEET_TABS);

  const blocks = [];
  const numericTables = [];

  tabs.forEach(function (tab) {
    const lastRow = Math.min(tab.getLastRow(), L.SHEET_ROWS);
    const lastCol = Math.min(tab.getLastColumn(), L.SHEET_COLS);
    if (lastRow <= 0 || lastCol <= 0) return;

    const rows = tab.getRange(1, 1, lastRow, lastCol).getDisplayValues()
      .map(function (row) { return row.map(normalizeText); })
      .filter(function (row) { return row.some(function (c) { return c !== ''; }); });
    if (rows.length === 0) return;

    const header = rows[0];
    const body = rows.slice(1);

    blocks.push(['[Tab: ' + tab.getName() + ']', header.join(' | ')]
      .concat(body.slice(0, 55).map(function (r) { return r.join(' | '); }))
      .join('\n'));

    numericTables.push.apply(numericTables, findNumericSeries_(tab.getName(), header, body));
  });

  return {
    accessStatus: CONFIG.SOURCE_ACCESS.ACCESSIBLE,
    platform: 'Google Sheets',
    text: blocks.join('\n\n').slice(0, L.TEXT_CHARS),
    numericTables: numericTables.slice(0, 6)
  };
}

/**
 * Finds a label column (the first one with non-numeric samples) and returns
 * one series per numeric column, so the assistant can chart the data.
 */
function findNumericSeries_(tabName, header, body) {
  const series = [];
  if (body.length < 2 || header.length < 2) return series;

  const labelIndex = header.findIndex(function (h, idx) {
    if (!h) return false;
    const samples = body.slice(0, 8).map(function (r) { return r[idx]; }).filter(Boolean);
    return samples.some(function (v) { return !isNumericText(v); });
  });
  if (labelIndex === -1) return series;

  for (let c = 0; c < header.length; c++) {
    if (c === labelIndex || !header[c]) continue;

    const points = [];
    body.slice(0, 20).forEach(function (r) {
      const label = r[labelIndex];
      const value = isNumericText(r[c]) ? parseLocaleNumber(r[c]) : NaN;
      if (label && !isNaN(value)) points.push({ label: label, value: value, display: r[c] });
    });

    if (points.length >= 2) {
      series.push({
        tab: tabName,
        labelColumn: header[labelIndex],
        valueColumn: header[c],
        data: points.slice(0, CONFIG.AI.MAX_CHART_POINTS)
      });
    }
  }
  return series;
}

/* ----------------------------------------------------------------------------
   Result builders and cache (private)
   -------------------------------------------------------------------------- */

function externalResult_(platform, note) {
  return {
    accessStatus: CONFIG.SOURCE_ACCESS.EXTERNAL,
    platform: platform,
    accessNote: note || 'Hosted on ' + platform + '. Its visual content cannot be read directly, so only the catalog metadata is available.',
    text: '',
    numericTables: []
  };
}

/** Permission errors become NO_PERMISSION; anything else is treated as unreadable (external). */
function failedRead_(err, platform, noun) {
  if (isPermissionError(err)) {
    return {
      accessStatus: CONFIG.SOURCE_ACCESS.NO_PERMISSION,
      platform: platform,
      accessNote: 'You do not have permission to open this ' + noun + '.',
      text: '',
      numericTables: []
    };
  }
  return externalResult_(platform, 'The content of this ' + noun + ' could not be read right now.');
}

function readCached_(cache, key) {
  try {
    const hit = cache.get(key);
    return hit ? JSON.parse(hit) : null;
  } catch (e) {
    return null;
  }
}

function writeCached_(cache, key, value) {
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length < CONFIG.AI.CACHE_MAX_ENTRY_CHARS) {
      cache.put(key, serialized, CONFIG.AI.CACHE_TTL_SECONDS);
    }
  } catch (e) {
    // Entries over the CacheService limit are simply not cached.
  }
}
