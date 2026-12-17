/**
 * Spreadsheet setup: custom menu, the Subcategory dropdown rule and helpers
 * that create tabs and columns. Menu actions call assertSpreadsheetContext_()
 * so they cannot be triggered from the web app.
 */

/** Adds the portal menu to the master spreadsheet. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu(CONFIG.PORTAL_TITLE)
    .addItem('Create / update Documents tab', 'createDocumentsTab')
    .addItem('Set up Subcategory column', 'configureSubcategoryColumn')
    .addItem('Add Image column', 'addImageColumn')
    .addItem('Add code-access columns', 'ensureCodeColumns')
    .addSeparator()
    .addItem('Set AI assistant Gemini API key', 'setGeminiApiKey')
    .addItem('Set AI assistant Vertex AI project', 'setVertexProject')
    .addItem('Clear AI assistant cache', 'clearAssistantCache')
    .addToUi();
}

/**
 * Simple trigger. The Subcategory dropdown ("Annual Goals") is only offered
 * when Category is "Indicators & Planning"; for any other category the
 * subcategory is cleared.
 */
function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const sheet = e.range.getSheet();
    const tabName = sheet.getName();
    if (tabName !== CONFIG.SHEETS.DASHBOARDS && tabName !== CONFIG.SHEETS.DOCUMENTS) return;

    const row = e.range.getRow();
    if (row < 2) return;

    const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getDisplayValues()[0];
    const categoryIndex = findColumnIndex(headers, CONFIG.COLUMNS.CATEGORY);
    const subcategoryIndex = findColumnIndex(headers, CONFIG.COLUMNS.SUBCATEGORY);
    if (categoryIndex === -1 || subcategoryIndex === -1) return;
    if (e.range.getColumn() !== categoryIndex + 1) return;

    const category = normalizeCategory(e.range.getDisplayValue());
    const subcategoryCell = sheet.getRange(row, subcategoryIndex + 1);

    if (category === CONFIG.CATEGORIES.PLANNING) {
      subcategoryCell.setDataValidation(buildSubcategoryRule_());
    } else {
      subcategoryCell.clearContent();
      subcategoryCell.clearDataValidations();
    }
  } catch (error) {
    console.error('onEdit failed:', error);
  }
}

/** Menu action: creates the Documents tab, or rewrites its headers while it is still empty. */
function createDocumentsTab() {
  assertSpreadsheetContext_();
  ensureDocumentsSheet_();
  showNotice('The "' + CONFIG.SHEETS.DOCUMENTS + '" tab is ready with the columns: ' + getDocumentHeaders_().join(', ') + '.');
}

/** Returns the Documents tab, creating it with the official headers when missing or still empty. */
function ensureDocumentsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const headers = getDocumentHeaders_();

  let sheet = ss.getSheetByName(CONFIG.SHEETS.DOCUMENTS);
  if (!sheet) sheet = ss.insertSheet(CONFIG.SHEETS.DOCUMENTS);

  if (sheet.getLastRow() <= 1) {
    sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), headers.length)).clear();
    sheet.getRange(1, 1, 1, headers.length).setValues([headers])
      .setBackground(CONFIG.STYLE.HEADER_DOCS)
      .setFontColor(CONFIG.STYLE.HEADER_TEXT)
      .setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.autoResizeColumns(1, headers.length);
  }
  return sheet;
}

/** Menu action: adds Subcategory next to Category and applies the dropdown rule. */
function configureSubcategoryColumn() {
  assertSpreadsheetContext_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
  if (!sheet) {
    showNotice('The "' + CONFIG.SHEETS.DASHBOARDS + '" tab was not found.');
    return;
  }

  const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getDisplayValues()[0];
  const categoryIndex = findColumnIndex(headers, CONFIG.COLUMNS.CATEGORY);
  if (categoryIndex === -1) {
    showNotice('The "' + CONFIG.COLUMNS.CATEGORY + '" column was not found in the first row.');
    return;
  }

  let subcategoryIndex = findColumnIndex(headers, CONFIG.COLUMNS.SUBCATEGORY);
  if (subcategoryIndex === -1) {
    sheet.insertColumnAfter(categoryIndex + 1);
    subcategoryIndex = categoryIndex + 1;
    sheet.getRange(1, subcategoryIndex + 1)
      .setValue(CONFIG.COLUMNS.SUBCATEGORY)
      .setBackground(CONFIG.STYLE.HEADER_DARK)
      .setFontColor(CONFIG.STYLE.HEADER_TEXT)
      .setFontWeight('bold');
    sheet.setColumnWidth(subcategoryIndex + 1, 170);
  }

  // One batched write instead of one call per row.
  const rowCount = Math.max(sheet.getLastRow(), 100) - 1;
  const categories = sheet.getRange(2, categoryIndex + 1, rowCount, 1).getDisplayValues();
  const rule = buildSubcategoryRule_();
  const rules = categories.map(function (r) {
    const isPlanningOrEmpty = !r[0] || normalizeCategory(r[0]) === CONFIG.CATEGORIES.PLANNING;
    return [isPlanningOrEmpty ? rule : null];
  });
  sheet.getRange(2, subcategoryIndex + 1, rowCount, 1).setDataValidations(rules);

  showNotice('Subcategory column ready. Choose "' + CONFIG.SUBCATEGORY_ANNUAL_GOALS + '" on rows in the "' + CONFIG.CATEGORIES.PLANNING + '" category.');
}

/** Menu action: adds the Image column to the Dashboards tab if missing. */
function addImageColumn() {
  assertSpreadsheetContext_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
  if (!sheet) {
    showNotice('The "' + CONFIG.SHEETS.DASHBOARDS + '" tab was not found.');
    return;
  }

  const lastColumn = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0];

  if (findColumnIndex(headers, CONFIG.COLUMNS.IMAGE) !== -1) {
    showNotice('The "' + CONFIG.COLUMNS.IMAGE + '" column already exists.');
    return;
  }

  const newColumn = lastColumn + 1;
  sheet.getRange(1, newColumn)
    .setValue(CONFIG.COLUMNS.IMAGE)
    .setBackground(CONFIG.STYLE.HEADER_DARK)
    .setFontColor(CONFIG.STYLE.HEADER_TEXT)
    .setFontWeight('bold');
  sheet.setColumnWidth(newColumn, 260);
  showNotice('"' + CONFIG.COLUMNS.IMAGE + '" column added. Paste a Google Drive share link for each screenshot.');
}

/** Official headers of the Documents tab (no source-sheet or code columns). */
function getDocumentHeaders_() {
  const C = CONFIG.COLUMNS;
  return [C.TITLE, C.TYPE, C.CATEGORY, C.SUBCATEGORY, C.DESCRIPTION, C.LINK,
    C.MAINTAINER, C.REFRESH, C.IMAGE, C.STATUS, C.KEYWORDS];
}

/** Dropdown rule that offers only "Annual Goals". */
function buildSubcategoryRule_() {
  return SpreadsheetApp.newDataValidation()
    .requireValueInList([CONFIG.SUBCATEGORY_ANNUAL_GOALS], true)
    .setAllowInvalid(false)
    .build();
}
