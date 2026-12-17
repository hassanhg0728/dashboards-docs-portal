/**
 * Quick checks to run from the Apps Script editor (Run > function name) and
 * read in the Execution log. They let you verify the backend against the real
 * Google services before the web UI is deployed. They only log; delete this
 * file if you prefer not to ship it.
 */

/** Loads the portal and prints what the signed-in user would see. */
function debugPortal() {
  const data = getPortalData();
  console.log(JSON.stringify({
    success: data.success,
    message: data.message || '',
    user: data.user,
    dashboards: (data.dashboards || []).map(function (d) { return d.title + ' [' + d.codeAccessState + ']'; }),
    documents: (data.documents || []).map(function (d) { return d.title; })
  }, null, 2));
}

/** Asks the AI assistant a sample question about the dashboards. */
function debugAssistant() {
  const result = askAssistant('Which region has the best recovery rate?', CONFIG.PORTAL_MODE.DASHBOARDS, []);
  console.log(JSON.stringify({
    success: result.success,
    message: result.message || '',
    engine: result.engine,
    usedFallback: result.usedFallback,
    baseSummary: result.baseSummary,
    sources: result.sources
  }, null, 2));
  console.log(result.answer || '');
}

/** Asks the AI assistant a sample question about the documentation. */
function debugAssistantDocuments() {
  const result = askAssistant('What is the discount approval limit?', CONFIG.PORTAL_MODE.DOCUMENTS, []);
  console.log(result.success ? result.answer : result.message);
}

/**
 * Shows which Gemini models your API key can call and which of them the assistant will try.
 * Run it after saving the key. If the configured models are missing from the list, set the script
 * property ASSISTANT_GEMINI_MODELS to model names taken from the list.
 */
function debugGeminiModels() {
  const key = (PropertiesService.getScriptProperties().getProperty(CONFIG.PROPS.GEMINI_API_KEY) || '').trim();
  if (!key) {
    console.log('No Gemini API key saved. Use the spreadsheet menu: Set AI assistant Gemini API key.');
    return;
  }
  const result = listGeminiModels_(key);
  if (!result.success) {
    console.log('Could not list the models (' + result.message + '). Check that the key is valid.');
    return;
  }
  const configured = getGeminiModels_();
  console.log('Models the assistant will try, in order: ' + configured.join(', '));
  configured.forEach(function (name) {
    console.log((result.models.indexOf(name) !== -1 ? 'AVAILABLE   ' : 'NOT LISTED  ') + name);
  });
  console.log('All models this key can call (' + result.models.length + '):\n' + result.models.join('\n'));
}
