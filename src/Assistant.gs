/**
 * Ask AI, the portal's AI assistant: public API called from the front end.
 *
 * Flow of askAssistant():
 *   validate -> rate limit -> collect the user's authorized sources ->
 *   Gemini / Vertex (if configured and not in demo mode) -> native engine
 *   as the fallback.
 *
 * Responses use plain objects the UI renders:
 *   { success, answer, sources[], chart, engine, usedFallback, baseSummary }
 *   { success: false, message }
 */

/**
 * Quick summary of what the user's knowledge base looks like, shown when the
 * assistant opens. mode: "DASHBOARDS" or "DOCUMENTS".
 */
function getAssistantStatus(mode) {
  try {
    const portalMode = normalizePortalMode_(mode);
    const user = getUserProfile();
    const base = collectKnowledgeBase_(portalMode, user);

    return {
      success: true,
      mode: portalMode,
      user: user.shortName || user.name,
      engine: resolveEngine_().name,
      baseSummary: base.summary
    };
  } catch (error) {
    console.error('getAssistantStatus failed:', error);
    return fail_('Could not check the AI assistant knowledge base: ' + error.message);
  }
}

/**
 * Answers a question using only what the signed-in user is allowed to read.
 * history: [{ question, answer }, ...] kept by the browser for follow-ups.
 */
function askAssistant(question, mode, history) {
  const text = normalizeText(question);
  if (!text) return fail_('Type a question or analysis request for the AI assistant.');
  if (text.length > CONFIG.AI.MAX_QUESTION_CHARS) {
    return fail_('Questions are limited to ' + CONFIG.AI.MAX_QUESTION_CHARS + ' characters.');
  }

  const limit = checkRateLimit_();
  if (!limit.allowed) {
    return fail_('Too many questions in a short time. Try again in ' + limit.retryAfter + ' seconds.');
  }

  try {
    const portalMode = normalizePortalMode_(mode);
    const user = getUserProfile();
    const base = collectKnowledgeBase_(portalMode, user);
    const engine = resolveEngine_();

    let result = null;
    if (engine.name === CONFIG.ASSISTANT.ENGINE.GEMINI) {
      result = callGeminiWithApiKey_(engine.credential, text, portalMode, user, base, history);
    } else if (engine.name === CONFIG.ASSISTANT.ENGINE.VERTEX) {
      result = callVertexAi_(engine.credential, text, portalMode, user, base, history);
    }

    // No AI configured, or the AI service failed: answer with the native engine.
    const usedFallback = engine.name !== CONFIG.ASSISTANT.ENGINE.NATIVE && !(result && result.success);
    if (!result || !result.success) result = runNativeEngine_(text, portalMode, user, base);

    return {
      success: true,
      answer: result.answer,
      sources: result.sources || [],
      chart: result.chart || null,
      engine: result.engine || CONFIG.ASSISTANT.ENGINE.NATIVE,
      usedFallback: usedFallback,
      baseSummary: base.summary
    };
  } catch (error) {
    console.error('askAssistant failed:', error);
    return fail_('Something went wrong while processing your question: ' + error.message);
  }
}

/* ----------------------------------------------------------------------------
   Engine selection and rate limiting (private)
   -------------------------------------------------------------------------- */

function normalizePortalMode_(mode) {
  return String(mode || '').toUpperCase() === CONFIG.PORTAL_MODE.DOCUMENTS
    ? CONFIG.PORTAL_MODE.DOCUMENTS
    : CONFIG.PORTAL_MODE.DASHBOARDS;
}

/**
 * Picks the engine from the script properties. The demo always uses the
 * native engine, so nobody can spend the owner's AI quota.
 */
function resolveEngine_() {
  const E = CONFIG.ASSISTANT.ENGINE;
  if (isDemoMode_()) return { name: E.NATIVE, credential: '' };

  const props = PropertiesService.getScriptProperties();
  const apiKey = cleanApiKey_(props.getProperty(CONFIG.PROPS.GEMINI_API_KEY));
  if (apiKey) return { name: E.GEMINI, credential: apiKey };

  const vertexProject = (props.getProperty(CONFIG.PROPS.VERTEX_PROJECT_ID) || '').trim();
  if (vertexProject) return { name: E.VERTEX, credential: vertexProject };

  return { name: E.NATIVE, credential: '' };
}

/**
 * Cleans a pasted API key: trims it and removes matching quotes around it. Returns '' when the result
 * is not 16 to 400 visible ASCII characters without spaces (which also rules out line breaks, so the
 * key can safely travel in an HTTP header). Google has used more than one key format, so the check
 * is deliberately permissive about which characters appear.
 */
function cleanApiKey_(raw) {
  let key = String(raw === null || raw === undefined ? '' : raw).trim();
  const quoted = key.match(/^(["'`])(.*)\1$/);
  if (quoted) key = quoted[2].trim();
  return /^[\x21-\x7e]{16,400}$/.test(key) ? key : '';
}

/**
 * Per-user limit on questions, so a single account cannot burn through the
 * AI quota. Uses the user cache; in the demo (where everyone is "me") it
 * becomes a global limit.
 */
function checkRateLimit_() {
  const A = CONFIG.AI;
  const windowMs = A.RATE_LIMIT_WINDOW_SECONDS * 1000;
  const cache = CacheService.getUserCache();
  const now = Date.now();

  let state = null;
  try {
    state = JSON.parse(cache.get('assistant_rate') || 'null');
  } catch (e) {
    state = null;
  }
  if (!state || now - state.start >= windowMs) state = { start: now, count: 0 };

  const secondsLeft = Math.max(1, Math.ceil((state.start + windowMs - now) / 1000));
  if (state.count >= A.RATE_LIMIT_MAX) return { allowed: false, retryAfter: secondsLeft };

  state.count++;
  cache.put('assistant_rate', JSON.stringify(state), secondsLeft);
  return { allowed: true };
}

/* ----------------------------------------------------------------------------
   Menu actions (spreadsheet only)
   -------------------------------------------------------------------------- */

/** Stores (or removes) the Gemini API key in the script properties. */
function setGeminiApiKey() {
  assertSpreadsheetContext_();
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const current = props.getProperty(CONFIG.PROPS.GEMINI_API_KEY) || '';
  const masked = current ? ' (current: ' + current.substring(0, 4) + '...' + current.slice(-4) + ')' : ' (none set)';

  const answer = ui.prompt(
    'Set AI assistant Gemini API key',
    'Paste the Google Gemini API key' + masked + '.\nLeave it empty and press OK to remove it and use only the native engine:',
    ui.ButtonSet.OK_CANCEL
  );
  if (answer.getSelectedButton() !== ui.Button.OK) return;

  const typed = String(answer.getResponseText() || '').trim();
  const key = cleanApiKey_(typed);
  if (!typed) {
    props.deleteProperty(CONFIG.PROPS.GEMINI_API_KEY);
    ui.alert('API key removed. The AI assistant will use the native analytical engine.');
  } else if (!key) {
    ui.alert('That does not look like an API key: it must be 16 to 400 visible characters with no spaces or line breaks. Copy it again from Google AI Studio. Nothing was saved.');
  } else {
    props.setProperty(CONFIG.PROPS.GEMINI_API_KEY, key);
    ui.alert('API key saved on the server.');
  }
}

/** Stores (or removes) the Google Cloud project used for Vertex AI. */
function setVertexProject() {
  assertSpreadsheetContext_();
  const ui = SpreadsheetApp.getUi();
  const props = PropertiesService.getScriptProperties();
  const current = props.getProperty(CONFIG.PROPS.VERTEX_PROJECT_ID) || '';

  const answer = ui.prompt(
    'Set AI assistant Vertex AI project',
    'Enter the Google Cloud project ID with Vertex AI enabled' + (current ? ' (current: ' + current + ')' : '') + '.\nLeave it empty to remove it:',
    ui.ButtonSet.OK_CANCEL
  );
  if (answer.getSelectedButton() !== ui.Button.OK) return;

  const projectId = String(answer.getResponseText() || '').trim();
  if (!projectId) {
    props.deleteProperty(CONFIG.PROPS.VERTEX_PROJECT_ID);
    ui.alert('Vertex AI settings removed.');
  } else if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) {
    ui.alert('That is not a valid Google Cloud project ID. Nothing was saved.');
  } else {
    props.setProperty(CONFIG.PROPS.VERTEX_PROJECT_ID, projectId);
    props.setProperty(CONFIG.PROPS.VERTEX_LOCATION, CONFIG.AI.VERTEX_DEFAULT_LOCATION);
    ui.alert('Vertex AI project "' + projectId + '" saved.');
  }
}

/** Bumps the cache version so the next questions re-read every Doc and Sheet. */
function clearAssistantCache() {
  assertSpreadsheetContext_();
  PropertiesService.getScriptProperties().setProperty(CONFIG.PROPS.CACHE_VERSION, String(Date.now()));
  showNotice('AI assistant cache cleared. The next questions will read the Docs and Sheets again.');
}
