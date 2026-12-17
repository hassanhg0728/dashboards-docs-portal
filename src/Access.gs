/**
 * Code-access requests: a user asks a dashboard owner for permission to view
 * the dashboard's source code, and the owner approves or denies it.
 *
 * Security notes
 * - Approving is never a side effect of opening a link. The email points to a
 *   review page, and the decision is a server call that checks the signed-in
 *   user is the dashboard owner.
 * - Tokens are random UUIDs, single use (only "Pending" requests can be
 *   answered) and expire after CONFIG.ACCESS.REQUEST_TTL_DAYS.
 * - Everything that reaches HTML (emails, pages) goes through escapeHtml(),
 *   and everything written to the sheet goes through sanitizeForSheet().
 * - Any public function can be called from the browser by any portal user, so
 *   helpers end with "_" (Apps Script keeps those private).
 * - Writes are wrapped in a script lock so concurrent requests cannot
 *   overwrite each other.
 */

const TOKEN_PATTERN_ = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN_ = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ----------------------------------------------------------------------------
   Public API (called from the front end)
   -------------------------------------------------------------------------- */

/**
 * Returns the current user's code-access state for one dashboard, so the
 * modal can refresh its button after an approval.
 */
function checkCodeAccess(dashboardTitle) {
  const data = getPortalData();
  if (!data || !data.success) return { success: false };

  const title = normalizeText(dashboardTitle);
  const target = (data.dashboards || []).find(function (d) { return d.title === title; });
  if (!target) return { success: false };

  return {
    success: true,
    codeAccessState: target.codeAccessState,
    codeLink: target.codeLink
  };
}

/**
 * Registers a request and emails the dashboard owner a link to the review page.
 */
function requestCodeAccess(dashboardTitle, justification) {
  if (isDemoMode_()) return fail_(CONFIG.DEPLOYMENT.READ_ONLY_MESSAGE);
  try {
    const title = normalizeText(dashboardTitle);
    const user = getUserProfile();
    const requesterEmail = normalizeText(user.email).toLowerCase();

    if (!title) return fail_('Dashboard not identified.');
    if (!requesterEmail) {
      return fail_('We could not identify your account, so the request cannot be registered.');
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const dashboard = findDashboardRecord_(ss, title);
    if (!dashboard) return fail_('Dashboard not found in the catalog.');

    if (isCategoryWithoutCode(dashboard.category)) {
      return fail_('Code access is not available for ' + CONFIG.CATEGORIES.PLANNING + ' dashboards.');
    }

    let ownerEmail = dashboard.ownerEmail;
    if (!ownerEmail) {
      const spreadsheetOwner = ss.getOwner();
      ownerEmail = spreadsheetOwner ? spreadsheetOwner.getEmail() : '';
    }
    ownerEmail = normalizeText(ownerEmail).toLowerCase();

    if (!EMAIL_PATTERN_.test(ownerEmail)) {
      return fail_('No valid owner email is configured for this dashboard.');
    }
    if (ownerEmail === requesterEmail) {
      return { success: true, codeAccessState: CONFIG.CODE_ACCESS_STATE.ALLOWED, message: 'You own this dashboard.' };
    }

    const reason = normalizeText(justification).slice(0, CONFIG.ACCESS.MAX_JUSTIFICATION_CHARS) || 'Not provided';

    return withLock_(function () {
      const sheet = getRequestsSheet_(ss);
      const requests = readRequests_(sheet);
      const T = CONFIG.REQUEST_STATUS;
      let pendingCount = 0;

      for (let i = 0; i < requests.length; i++) {
        const req = requests[i];
        if (req.requesterEmail !== requesterEmail) continue;

        const status = effectiveStatus_(req);
        if (status === T.PENDING) pendingCount++;

        if (req.dashboard.toLowerCase() === title.toLowerCase()) {
          if (status === T.APPROVED) {
            return { success: true, codeAccessState: CONFIG.CODE_ACCESS_STATE.ALLOWED, message: 'Your access is already approved.' };
          }
          if (status === T.PENDING) {
            return { success: true, codeAccessState: CONFIG.CODE_ACCESS_STATE.PENDING, message: 'A request is already waiting for the owner.' };
          }
        }
      }

      if (pendingCount >= CONFIG.ACCESS.MAX_PENDING_PER_USER) {
        return fail_('You have too many pending requests. Wait for the owners to answer before sending more.');
      }

      const token = Utilities.getUuid();
      const now = new Date();
      const rowNumber = appendRequestRow_(sheet, [
        token,
        now,
        title,
        user.name,
        requesterEmail,
        ownerEmail,
        T.PENDING,
        reason,
        ''
      ]);

      try {
        MailApp.sendEmail({
          to: ownerEmail,
          subject: '[' + CONFIG.PORTAL_TITLE + '] Code access request: ' + title,
          htmlBody: buildRequestEmailHtml_({
            maintainer: dashboard.maintainer,
            requesterName: user.name,
            requesterEmail: requesterEmail,
            title: title,
            requestedAt: formatTimestamp(now),
            reason: reason,
            reviewUrl: buildReviewUrl_(token)
          }),
          body: 'Open this link to review the request: ' + buildReviewUrl_(token)
        });
      } catch (mailError) {
        sheet.deleteRow(rowNumber); // do not leave a pending request nobody was told about
        throw mailError;
      }

      return {
        success: true,
        codeAccessState: CONFIG.CODE_ACCESS_STATE.PENDING,
        message: 'Request sent to ' + ownerEmail + '.'
      };
    });
  } catch (error) {
    console.error('requestCodeAccess failed:', error);
    return fail_('Could not send the request: ' + error.message);
  }
}

/**
 * Records the owner's decision. Called by the review page buttons.
 * decision: "approve" or "deny".
 */
function respondToAccessRequest(token, decision) {
  if (isDemoMode_()) return fail_(CONFIG.DEPLOYMENT.READ_ONLY_MESSAGE);
  try {
    const tokenValue = normalizeText(token);
    const action = String(decision || '').toLowerCase();

    if (!TOKEN_PATTERN_.test(tokenValue)) return fail_('Invalid link.');
    if (action !== 'approve' && action !== 'deny') return fail_('Unknown decision.');

    const responderEmail = normalizeText(getUserProfile().email).toLowerCase();
    if (!responderEmail) {
      return fail_('We could not identify your account. Sign in with the dashboard owner account.');
    }

    return withLock_(function () {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = ss.getSheetByName(CONFIG.SHEETS.ACCESS_REQUESTS);
      const found = sheet ? findRequestByToken_(sheet, tokenValue) : null;
      if (!found) return fail_('Request not found.');

      const req = found.request;
      const T = CONFIG.REQUEST_STATUS;
      const C = CONFIG.REQUEST_COL;

      if (responderEmail !== req.ownerEmail) {
        return fail_('Only the dashboard owner can answer this request.');
      }

      const status = effectiveStatus_(req);
      if (status === T.EXPIRED) {
        sheet.getRange(found.rowNumber, C.STATUS + 1).setValue(T.EXPIRED);
        return fail_('This request expired. Ask the requester to send a new one.');
      }
      if (status !== T.PENDING) {
        return fail_('This request was already answered (' + status + ').');
      }

      const approved = action === 'approve';
      sheet.getRange(found.rowNumber, C.STATUS + 1).setValue(approved ? T.APPROVED : T.DENIED);
      sheet.getRange(found.rowNumber, C.ANSWERED_AT + 1).setValue(new Date());

      if (approved) addEmailToCodeAccess_(ss, req.dashboard, req.requesterEmail);
      notifyRequester_(req, approved); // never blocks the decision

      return {
        success: true,
        decision: action,
        message: approved
          ? 'Access granted to ' + req.requesterEmail + '.'
          : 'Request denied.'
      };
    });
  } catch (error) {
    console.error('respondToAccessRequest failed:', error);
    return fail_('Could not save the decision: ' + error.message);
  }
}

/** Menu action (only works from the spreadsheet): adds the code-access columns. */
function ensureCodeColumns() {
  assertSpreadsheetContext_();
  ensureCodeColumns_();
  showNotice('The code-access columns are ready on the "' + CONFIG.SHEETS.DASHBOARDS + '" tab.');
}

/** Makes sure the Dashboards tab has the code-access columns. */
function ensureCodeColumns_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
  if (!sheet) return;

  const lastColumn = Math.max(sheet.getLastColumn(), 1);
  const headers = sheet.getRange(1, 1, 1, lastColumn).getDisplayValues()[0];
  const needed = [CONFIG.COLUMNS.CODE_LINK, CONFIG.COLUMNS.OWNER_EMAIL, CONFIG.COLUMNS.CODE_ACCESS];

  let nextColumn = lastColumn;
  needed.forEach(function (name) {
    if (findColumnIndex(headers, name) === -1) {
      nextColumn++;
      sheet.getRange(1, nextColumn)
        .setValue(name)
        .setBackground(CONFIG.STYLE.HEADER_DARK)
        .setFontColor(CONFIG.STYLE.HEADER_TEXT)
        .setFontWeight('bold');
    }
  });
}

/* ----------------------------------------------------------------------------
   Review page (served by doGet when the URL has ?action=review&token=...)
   -------------------------------------------------------------------------- */

/**
 * Builds the page the owner sees after clicking the email link. Opening it
 * changes nothing: the decision happens when a button is pressed.
 */
function renderAccessReviewPage_(token) {
  if (isDemoMode_()) return renderMessagePage_('Demo mode', CONFIG.DEPLOYMENT.READ_ONLY_MESSAGE, false);
  const tokenValue = normalizeText(token);
  if (!TOKEN_PATTERN_.test(tokenValue)) {
    return renderMessagePage_('Invalid link', 'This link is not valid.', false);
  }

  const viewerEmail = normalizeText(getUserProfile().email).toLowerCase();
  if (!viewerEmail) {
    return renderMessagePage_(
      'Sign in required',
      'We could not identify your account. Open this link while signed in with the dashboard owner account.',
      false
    );
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(CONFIG.SHEETS.ACCESS_REQUESTS);
  const found = sheet ? findRequestByToken_(sheet, tokenValue) : null;
  if (!found) {
    return renderMessagePage_('Request not found', 'This request does not exist or was removed.', false);
  }

  const req = found.request;
  if (viewerEmail !== req.ownerEmail) {
    return renderMessagePage_(
      'Not authorized',
      'Only the dashboard owner can review this request. Sign in with the owner account and open the link again.',
      false
    );
  }

  const status = effectiveStatus_(req);
  if (status === CONFIG.REQUEST_STATUS.EXPIRED) {
    return renderMessagePage_('Request expired', 'This request is older than ' + CONFIG.ACCESS.REQUEST_TTL_DAYS + ' days. Ask the requester to send a new one.', false);
  }
  if (status !== CONFIG.REQUEST_STATUS.PENDING) {
    return renderMessagePage_('Already answered', 'This request was already answered: ' + status + '.', status === CONFIG.REQUEST_STATUS.APPROVED);
  }

  const html = [
    '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">',
    '<style>', PAGE_CSS_, '</style></head><body><div class="card">',
    '<h2>Code access request</h2>',
    '<p class="muted">Review before deciding. Nothing changes until you choose.</p>',
    '<div class="box">',
    '<div><strong>Dashboard:</strong> ' + escapeHtml(req.dashboard) + '</div>',
    '<div><strong>Requester:</strong> ' + escapeHtml(req.requester) + ' (' + escapeHtml(req.requesterEmail) + ')</div>',
    '<div><strong>Requested at:</strong> ' + escapeHtml(formatTimestamp(toDate_(req.requestedAt))) + '</div>',
    '<div><strong>Justification:</strong> ' + escapeHtml(req.justification) + '</div>',
    '</div>',
    '<div class="actions">',
    '<button id="approve" class="btn primary" onclick="send(\'approve\')">Allow code access</button>',
    '<button id="deny" class="btn" onclick="send(\'deny\')">Deny</button>',
    '</div><p id="result" class="muted"></p></div>',
    '<script>',
    'var TOKEN = ' + JSON.stringify(tokenValue) + ';',
    'function send(decision) {',
    '  document.getElementById("approve").disabled = true;',
    '  document.getElementById("deny").disabled = true;',
    '  google.script.run',
    '    .withSuccessHandler(function (res) {',
    '      document.getElementById("result").textContent = res && res.message ? res.message : "Done.";',
    '    })',
    '    .withFailureHandler(function (err) {',
    '      document.getElementById("result").textContent = "Something went wrong: " + err.message;',
    '    })',
    '    .respondToAccessRequest(TOKEN, decision);',
    '}',
    '</script></body></html>'
  ].join('');

  return HtmlService.createHtmlOutput(html)
    .setTitle('Code access request | ' + CONFIG.PORTAL_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Simple full-page message (errors, confirmations). Text is escaped. */
function renderMessagePage_(title, message, success) {
  const color = success ? '#16A34A' : '#DC2626';
  const html =
    '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><style>' + PAGE_CSS_ + '</style></head><body>' +
    '<div class="card"><div class="badge" style="background:' + color + '">' + (success ? '&#10003;' : '!') + '</div>' +
    '<h2>' + escapeHtml(title) + '</h2><p class="muted">' + escapeHtml(message) + '</p></div></body></html>';

  return HtmlService.createHtmlOutput(html)
    .setTitle(title + ' | ' + CONFIG.PORTAL_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

const PAGE_CSS_ = [
  'body{font-family:Arial,sans-serif;background:#0A0A0A;color:#F8FAFC;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px;box-sizing:border-box}',
  '.card{background:#141414;border:1px solid #262626;border-radius:16px;max-width:520px;width:100%;padding:32px;text-align:center}',
  '.badge{width:52px;height:52px;border-radius:50%;color:#fff;font-size:26px;font-weight:bold;display:inline-flex;align-items:center;justify-content:center;margin-bottom:16px}',
  'h2{margin:0 0 12px;font-size:20px}',
  '.muted{color:#CBD5E1;font-size:14px;line-height:1.6}',
  '.box{text-align:left;background:#0F172A;border:1px solid #1E293B;border-radius:10px;padding:14px 16px;margin:18px 0;font-size:14px;line-height:1.7;word-break:break-word}',
  '.actions{display:flex;gap:10px;justify-content:center;flex-wrap:wrap}',
  '.btn{border:1px solid #334155;background:#1E293B;color:#F8FAFC;padding:12px 18px;border-radius:8px;font-weight:bold;cursor:pointer;font-size:14px}',
  '.btn.primary{background:#2563EB;border-color:#2563EB}',
  '.btn:disabled{opacity:.5;cursor:default}'
].join('');

/* ----------------------------------------------------------------------------
   Request sheet helpers (private)
   -------------------------------------------------------------------------- */

/**
 * Per-user map used when the catalog is built: dashboard title (lowercase)
 * mapped to the request status (lowercase). "approved" always wins, and
 * expired requests are ignored.
 */
function getUserRequestMap_(ss, userEmail) {
  const map = {};
  const email = normalizeText(userEmail).toLowerCase();
  if (!email) return map;

  const sheet = ss.getSheetByName(CONFIG.SHEETS.ACCESS_REQUESTS);
  if (!sheet || sheet.getLastRow() <= 1) return map;

  readRequests_(sheet).forEach(function (req) {
    if (!req.dashboard || req.requesterEmail !== email) return;
    const status = effectiveStatus_(req).toLowerCase();
    const key = req.dashboard.toLowerCase();
    if (status === CONFIG.REQUEST_STATUS.EXPIRED.toLowerCase()) return;
    if (map[key] !== CONFIG.REQUEST_STATUS.APPROVED.toLowerCase()) map[key] = status;
  });
  return map;
}

/** Gets (or creates) the Access Requests tab. */
function getRequestsSheet_(ss) {
  let sheet = ss.getSheetByName(CONFIG.SHEETS.ACCESS_REQUESTS);
  if (sheet) return sheet;

  sheet = ss.insertSheet(CONFIG.SHEETS.ACCESS_REQUESTS);
  const headers = CONFIG.REQUEST_HEADERS;
  sheet.getRange(1, 1, 1, headers.length).setValues([headers])
    .setBackground(CONFIG.STYLE.HEADER_DARK)
    .setFontColor(CONFIG.STYLE.HEADER_TEXT)
    .setFontWeight('bold');
  sheet.setFrozenRows(1);
  sheet.hideColumns(CONFIG.REQUEST_COL.TOKEN + 1);
  return sheet;
}

/**
 * Appends one row with explicit formats: text columns are stored as plain
 * text (no formula parsing) and date columns keep real dates. Returns the
 * row number.
 */
function appendRequestRow_(sheet, values) {
  const C = CONFIG.REQUEST_COL;
  const row = sheet.getLastRow() + 1;
  const formats = CONFIG.REQUEST_HEADERS.map(function (_, i) {
    return (i === C.REQUESTED_AT || i === C.ANSWERED_AT) ? CONFIG.DATE_FORMAT : '@';
  });

  const safe = values.map(function (value, i) {
    return (i === C.REQUESTED_AT || i === C.ANSWERED_AT || i === C.TOKEN) ? value : sanitizeForSheet(value);
  });

  const range = sheet.getRange(row, 1, 1, values.length);
  range.setNumberFormats([formats]);
  range.setValues([safe]);
  return row;
}

/** Reads every request as a plain object. */
function readRequests_(sheet) {
  if (!sheet || sheet.getLastRow() <= 1) return [];
  return sheet.getDataRange().getValues().slice(1).map(toRequestObject_);
}

/** Finds one request by token. Returns { rowNumber, request } or null. */
function findRequestByToken_(sheet, token) {
  if (!sheet || sheet.getLastRow() <= 1) return null;
  const rows = sheet.getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (normalizeText(rows[i][CONFIG.REQUEST_COL.TOKEN]) === token) {
      return { rowNumber: i + 1, request: toRequestObject_(rows[i]) };
    }
  }
  return null;
}

function toRequestObject_(row) {
  const C = CONFIG.REQUEST_COL;
  return {
    token: normalizeText(row[C.TOKEN]),
    requestedAt: row[C.REQUESTED_AT],
    dashboard: normalizeText(row[C.DASHBOARD]),
    requester: normalizeText(row[C.REQUESTER]),
    requesterEmail: normalizeText(row[C.REQUESTER_EMAIL]).toLowerCase(),
    ownerEmail: normalizeText(row[C.OWNER_EMAIL]).toLowerCase(),
    status: normalizeText(row[C.STATUS]),
    justification: normalizeText(row[C.JUSTIFICATION])
  };
}

function toDate_(value) {
  return value instanceof Date ? value : new Date(value);
}

/** A pending request older than the TTL counts as expired. */
function effectiveStatus_(req) {
  if (req.status === CONFIG.REQUEST_STATUS.PENDING && isRequestExpired_(req.requestedAt)) {
    return CONFIG.REQUEST_STATUS.EXPIRED;
  }
  return req.status;
}

function isRequestExpired_(requestedAt) {
  const time = toDate_(requestedAt).getTime();
  if (isNaN(time)) return false;
  return Date.now() - time > CONFIG.ACCESS.REQUEST_TTL_DAYS * 24 * 60 * 60 * 1000;
}

/** Finds a dashboard row by exact title. Returns its category, owner and maintainer, or null. */
function findDashboardRecord_(ss, title) {
  const sheet = ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
  if (!sheet || sheet.getLastRow() <= 1) return null;

  const data = sheet.getDataRange().getDisplayValues();
  const headers = data[0];
  const iTitle = findColumnIndex(headers, CONFIG.COLUMNS.TITLE);
  const iCategory = findColumnIndex(headers, CONFIG.COLUMNS.CATEGORY);
  const iOwner = findColumnIndex(headers, CONFIG.COLUMNS.OWNER_EMAIL);
  const iMaintainer = findColumnIndex(headers, CONFIG.COLUMNS.MAINTAINER);
  if (iTitle === -1) return null;

  for (let i = 1; i < data.length; i++) {
    if (normalizeText(data[i][iTitle]) === title) {
      return {
        category: iCategory !== -1 ? normalizeCategory(data[i][iCategory]) : CONFIG.DEFAULT_CATEGORY,
        ownerEmail: iOwner !== -1 ? normalizeText(data[i][iOwner]) : '',
        maintainer: iMaintainer !== -1 ? normalizeText(data[i][iMaintainer]) : ''
      };
    }
  }
  return null;
}

/** Adds an approved email to the dashboard's "Code Access" cell. */
function addEmailToCodeAccess_(ss, dashboardTitle, email) {
  if (!email) return;
  ensureCodeColumns_();

  const sheet = ss.getSheetByName(CONFIG.SHEETS.DASHBOARDS);
  const data = sheet.getDataRange().getDisplayValues();
  const iTitle = findColumnIndex(data[0], CONFIG.COLUMNS.TITLE);
  const iAccess = findColumnIndex(data[0], CONFIG.COLUMNS.CODE_ACCESS);
  if (iTitle === -1 || iAccess === -1) return;

  for (let i = 1; i < data.length; i++) {
    if (normalizeText(data[i][iTitle]).toLowerCase() !== dashboardTitle.toLowerCase()) continue;

    const current = String(data[i][iAccess] || '')
      .split(/[,;\s]+/)
      .map(function (e) { return e.trim().toLowerCase(); })
      .filter(Boolean);

    if (current.indexOf(email.toLowerCase()) === -1) {
      current.push(email.toLowerCase());
      sheet.getRange(i + 1, iAccess + 1).setValue(current.join(', '));
    }
    return;
  }
}

/* ----------------------------------------------------------------------------
   Email helpers (private)
   -------------------------------------------------------------------------- */

function buildReviewUrl_(token) {
  return ScriptApp.getService().getUrl() + '?action=review&token=' + encodeURIComponent(token);
}

function buildRequestEmailHtml_(d) {
  return [
    '<div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">',
    '<div style="background:#0A0A0A;padding:20px 24px;color:#FFFFFF;">',
    '<div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#2563EB;font-weight:bold;">' + escapeHtml(CONFIG.PORTAL_TITLE) + '</div>',
    '<h2 style="margin:6px 0 0;font-size:18px;">New code access request</h2></div>',
    '<div style="padding:24px;color:#0F172A;line-height:1.6;font-size:14px;">',
    '<p>Hello' + (d.maintainer ? ', <strong>' + escapeHtml(d.maintainer) + '</strong>' : '') + '!</p>',
    '<p><strong>' + escapeHtml(d.requesterName) + '</strong> (' + escapeHtml(d.requesterEmail) + ') asked to view the source code of this dashboard:</p>',
    '<div style="background:#F8FAFC;border:1px solid #E2E8F0;border-radius:8px;padding:14px 16px;margin:16px 0;">',
    '<div><strong>Dashboard:</strong> ' + escapeHtml(d.title) + '</div>',
    '<div><strong>Requested at:</strong> ' + escapeHtml(d.requestedAt) + '</div>',
    '<div><strong>Justification:</strong> ' + escapeHtml(d.reason) + '</div></div>',
    '<p style="margin:22px 0;"><a href="' + escapeHtml(d.reviewUrl) + '" style="background:#2563EB;color:#FFFFFF;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold;display:inline-block;">Review request</a></p>',
    '<p style="font-size:12px;color:#64748B;">You will approve or deny it on the next page. Only the dashboard owner can answer, and the link expires in ' + CONFIG.ACCESS.REQUEST_TTL_DAYS + ' days.</p>',
    '</div></div>'
  ].join('');
}

/** Tells the requester what was decided. Failures are logged, not thrown. */
function notifyRequester_(req, approved) {
  if (!req.requesterEmail) return;
  try {
    const portalUrl = ScriptApp.getService().getUrl();
    const verdict = approved ? 'approved' : 'denied';
    const detail = approved
      ? 'The <strong>View code</strong> button is now available in the dashboard details.'
      : 'You can contact the owner if you need more context.';

    MailApp.sendEmail({
      to: req.requesterEmail,
      subject: '[' + CONFIG.PORTAL_TITLE + '] Code access ' + verdict + ': ' + req.dashboard,
      htmlBody: [
        '<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;border:1px solid #E2E8F0;border-radius:12px;overflow:hidden;">',
        '<div style="background:#0A0A0A;padding:18px 24px;color:#FFFFFF;"><strong style="color:#2563EB;">' + escapeHtml(CONFIG.PORTAL_TITLE) + '</strong></div>',
        '<div style="padding:24px;color:#0F172A;font-size:14px;line-height:1.6;">',
        '<p>Hello, <strong>' + escapeHtml(req.requester || 'there') + '</strong>!</p>',
        '<p>Your request for the code of <strong>' + escapeHtml(req.dashboard) + '</strong> was <strong>' + verdict + '</strong>.</p>',
        '<p>' + detail + '</p>',
        '<p style="margin-top:20px;"><a href="' + escapeHtml(portalUrl) + '" style="background:#2563EB;color:#FFFFFF;text-decoration:none;padding:11px 20px;border-radius:8px;font-weight:bold;display:inline-block;">Open the portal</a></p>',
        '</div></div>'
      ].join('')
    });
  } catch (error) {
    console.warn('Could not notify requester:', error);
  }
}

/* ----------------------------------------------------------------------------
   Small utilities (private)
   -------------------------------------------------------------------------- */

function fail_(message) {
  return { success: false, message: message };
}

/** Runs fn while holding the script lock, so sheet writes never interleave. */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(CONFIG.ACCESS.LOCK_TIMEOUT_MS);
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}
