/**
 * Web app entry point, user profile and private notes.
 */

/**
 * Serves the portal, or the access-review page when the URL carries
 * ?action=review&token=... (the link sent to dashboard owners).
 */
function doGet(e) {
  const params = (e && e.parameter) || {};

  if (params.action === 'review' && params.token) {
    return renderAccessReviewPage_(params.token);
  }

  const output = HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle(CONFIG.PORTAL_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');

  if (CONFIG.WEB.ALLOW_EMBEDDING) {
    output.setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return output;
}

/**
 * Name, email and initials of the signed-in user, derived from the email
 * (jane.doe@company.com becomes "Jane Doe", "JD"). When the account cannot
 * be identified a neutral guest profile is returned.
 */
function getUserProfile() {
  const guest = {
    name: CONFIG.DEFAULT_USER.name,
    shortName: CONFIG.DEFAULT_USER.shortName,
    email: '',
    initials: CONFIG.DEFAULT_USER.initials
  };

  try {
    const email = normalizeText(Session.getActiveUser().getEmail());
    if (!email) return guest;

    const localPart = email.split('@')[0];
    const parts = localPart
      .split(/[._-]+/)
      .filter(Boolean)
      .map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase(); });

    const name = parts.length > 0 ? parts.join(' ') : localPart;
    const shortName = parts.length >= 2 ? parts[0] + ' ' + parts[parts.length - 1] : name;
    const initials = parts.length >= 2
      ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      : name.substring(0, 2).toUpperCase();

    return { name: name, shortName: shortName, email: email, initials: initials };
  } catch (e) {
    return guest;
  }
}

/* ----------------------------------------------------------------------------
   Private notes (one user property per note)
   -------------------------------------------------------------------------- */

/**
 * Returns the signed-in user's notes as { [panelKey]: { text, updatedAt } }.
 * The text is plain text: the front end must render it with textContent or
 * escape it before using innerHTML.
 */
function getUserNotes() {
  if (isDemoMode_()) return {}; // user properties would be shared by every anonymous visitor
  try {
    const props = PropertiesService.getUserProperties().getProperties();
    const notes = {};

    Object.keys(props).forEach(function (storageKey) {
      if (storageKey.indexOf(CONFIG.NOTES.KEY_PREFIX) !== 0) return;
      try {
        const note = JSON.parse(props[storageKey]);
        if (note && note.k) notes[note.k] = { text: note.t || '', updatedAt: note.u || '' };
      } catch (parseError) {
        console.warn('Skipping unreadable note:', storageKey);
      }
    });
    return notes;
  } catch (error) {
    console.error('getUserNotes failed:', error);
    return {};
  }
}

/**
 * Saves a note for one panel. An empty text deletes it. Too-long text is
 * rejected instead of silently truncated, so the user never loses words.
 */
function saveUserNote(panelKey, text) {
  if (isDemoMode_()) return { success: false, message: CONFIG.DEPLOYMENT.READ_ONLY_MESSAGE };
  try {
    const key = normalizeText(panelKey);
    if (!key || key.length > CONFIG.NOTES.MAX_KEY_CHARS) {
      return { success: false, message: 'Invalid panel identifier.' };
    }

    const body = String(text || '').trim();
    if (body.length > CONFIG.NOTES.MAX_CHARS) {
      return { success: false, message: 'Notes are limited to ' + CONFIG.NOTES.MAX_CHARS + ' characters.' };
    }

    const store = PropertiesService.getUserProperties();
    const storageKey = noteStorageKey_(key);

    if (!body) {
      store.deleteProperty(storageKey);
      return { success: true, notes: getUserNotes() };
    }

    const isNew = store.getProperty(storageKey) === null;
    if (isNew && Object.keys(getUserNotes()).length >= CONFIG.NOTES.MAX_COUNT) {
      return { success: false, message: 'Note limit reached. Delete an old note first.' };
    }

    store.setProperty(storageKey, JSON.stringify({ k: key, t: body, u: formatTimestamp(new Date()) }));
    return { success: true, notes: getUserNotes() };
  } catch (error) {
    console.error('saveUserNote failed:', error);
    return { success: false, message: 'Could not save the note: ' + error.message };
  }
}

/** Stable, short property key for a panel key (SHA-256, first 24 hex chars). */
function noteStorageKey_(panelKey) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, panelKey, Utilities.Charset.UTF_8);
  const hex = bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  return CONFIG.NOTES.KEY_PREFIX + hex.slice(0, 24);
}
