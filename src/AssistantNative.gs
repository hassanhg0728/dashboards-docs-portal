/**
 * Native analytical engine: a deterministic fallback that answers from the
 * user's authorized sources with plain keyword ranking, no AI key needed.
 * The assistant uses it when no Gemini/Vertex key is configured, when the AI service
 * fails, and always in the public demo.
 *
 * The search helpers at the bottom are shared with the Gemini context builder.
 */

const STOPWORDS_ = [
  'the', 'and', 'for', 'what', 'which', 'who', 'whom', 'where', 'when', 'how', 'why',
  'about', 'data', 'can', 'you', 'please', 'this', 'that', 'these', 'those', 'with',
  'from', 'have', 'has', 'are', 'was', 'were', 'your', 'our', 'their', 'does', 'did',
  'tell', 'show', 'want', 'know', 'ask', 'any', 'all', 'there', 'here', 'into',
  'would', 'could', 'should', 'need', 'give', 'get', 'its', 'not', 'many', 'much', 'each', 'per'
];

/**
 * Answers a question from the knowledge base.
 * Returns { engine, answer, sources[], chart }.
 */
function runNativeEngine_(question, mode, user, base) {
  const isDocument = mode === CONFIG.PORTAL_MODE.DOCUMENTS;
  const portal = CONFIG.ASSISTANT.SHORT_NAMES[mode] || CONFIG.ASSISTANT.SHORT_NAMES.DASHBOARDS;
  const S = CONFIG.SOURCE_ACCESS;
  const sources = base.sources || [];
  const normalized = normalizeForSearch(question);
  const tokens = extractSearchTokens_(question);

  if (sources.length === 0) {
    return {
      engine: CONFIG.ASSISTANT.ENGINE.NATIVE,
      answer: 'There are no ' + (isDocument ? 'documents or spreadsheets in the "' + CONFIG.SHEETS.DOCUMENTS + '" tab'
        : 'dashboards in the "' + CONFIG.SHEETS.DASHBOARDS + '" tab') + ' to consult right now.',
      sources: [],
      chart: null
    };
  }

  const ranked = sources.map(function (source) {
    return { source: source, score: scoreSourceRelevance_(source, tokens) };
  }).sort(function (a, b) { return b.score - a.score; });

  const matches = ranked.filter(function (r) { return r.score > 0; });
  const selected = (matches.length > 0 ? matches : ranked).slice(0, 4).map(function (r) { return r.source; });

  const wantsOverview = /\b(all|summary|overview|how many|which|list|categories|chart|graph|analysis|analyze|analyse|indicators|everything)\b/.test(normalized);
  const asksAboutAccess = /\b(access|permission|permissions|restricted|blocked|cannot|can't|cant|unable|open)\b/.test(normalized);
  const wantsChart = /\b(chart|graph|plot)\b/.test(normalized);

  const lines = [];
  const used = {};          // titles of the sources that actually contributed to the answer
  let chart = null;

  // 0. Numeric question about a table the user can read: compute the answer from the data itself
  const dataAnswer = answerFromNumericSeries_(normalized, tokens, sources);
  if (dataAnswer) {
    lines.push(dataAnswer.text);
    chart = dataAnswer.chart;
    used[dataAnswer.sourceTitle] = true;
  }

  // 1. Restricted items the user asked about
  const restricted = selected.filter(function (s) { return s.accessStatus === S.NO_PERMISSION; });
  if (restricted.length > 0 && (matches.length > 0 || asksAboutAccess)) {
    restricted.forEach(function (s) {
      used[s.title] = true;
      lines.push('🔒 **Restricted: ' + s.title + '.** You do not have permission to read this file (' + s.platform +
        '). Ask **' + (s.maintainer || 'the owning team') + '** for access so I can consult its content.');
    });
  }

  // 2. Items hosted on external platforms
  const external = selected.filter(function (s) { return s.accessStatus === S.EXTERNAL; });
  if (external.length > 0 && matches.length > 0) {
    external.forEach(function (s) {
      used[s.title] = true;
      lines.push('🌐 **External platform (' + s.platform + '): ' + s.title + '.** I cannot read the visuals hosted on **' + s.platform +
        '**. From the catalog:\n• **Category:** ' + s.category + (s.subcategory ? ' (' + s.subcategory + ')' : '') +
        '\n• **Maintainer:** ' + (s.maintainer || 'Not provided') + ' | **Status:** ' + s.status +
        '\n• **Description:** ' + (s.description || 'No description registered.'));
    });
  }

  // 3. Real content from accessible sources
  const accessible = selected.filter(function (s) { return s.accessStatus === S.ACCESSIBLE; });

  if (dataAnswer) {
    // The computed answer already covers the question; skip header-only snippets.
  } else if (matches.length === 0 && !wantsOverview) {
    lines.push('I found no direct mention of your terms in the documentation available to you in the **' + portal + '**.');
    lines.push('• **Your base:** ' + base.summary.accessible + ' accessible, ' + base.summary.external +
      ' on external platforms and ' + base.summary.restricted + ' restricted.');
  } else {
    accessible.forEach(function (s) {
      used[s.title] = true;
      const snippets = extractRelevantSnippets_(s.text, tokens, 3);
      if (snippets.length > 0) {
        lines.push('📄 **' + s.title + '** (' + s.platform + ' • Maintainer: ' + (s.maintainer || 'N/A') + '):\n' +
          snippets.map(function (t) { return '• ' + t; }).join('\n'));
      } else {
        lines.push('📌 **' + s.title + '** (' + s.category + (s.subcategory ? ' • ' + s.subcategory : '') + '): ' +
          (s.description || 'No detailed description.') + ' *(Maintainer: ' + (s.maintainer || 'N/A') + ' • Status: ' + s.status + ')*');
      }

      // Chart from the series of this source that best matches the question
      if (!chart && s.numericTables && s.numericTables.length > 0) {
        const best = s.numericTables
          .map(function (series) { return { series: series, score: scoreSeries_(series, tokens) }; })
          .sort(function (a, b) { return b.score - a.score; })[0];
        chart = buildSeriesChart_(s.title, best.series);
      }
    });
  }

  // Overview or chart requested but no sheet had a numeric series: chart the catalog itself
  if (!chart && (wantsOverview || wantsChart)) {
    const perCategory = {};
    sources.forEach(function (s) {
      const key = s.subcategory ? s.category + ' (' + s.subcategory + ')' : s.category;
      perCategory[key] = (perCategory[key] || 0) + 1;
    });
    const labels = Object.keys(perCategory);
    if (labels.length >= 1) {
      chart = {
        title: 'Catalog distribution (' + portal + ') by category',
        type: 'bar',
        labels: labels,
        values: labels.map(function (k) { return perCategory[k]; }),
        unit: isDocument ? 'docs' : 'dashboards'
      };
    }
  }

  if (lines.length === 0) {
    lines.push('I checked the **' + portal + '** base (' + base.summary.total + ' items: ' + base.summary.accessible +
      ' accessible, ' + base.summary.external + ' external, ' + base.summary.restricted + ' restricted). Ask by the name of a ' +
      (isDocument ? 'document or spreadsheet' : 'dashboard') + ', an indicator or a maintainer for details.');
  }

  lines.push('_Answered only from the documentation authorized for **' + (user.shortName || user.name) + '** (native analytical engine)._');

  return {
    engine: CONFIG.ASSISTANT.ENGINE.NATIVE,
    answer: lines.join('\n\n'),
    sources: (function () {
      const contributing = selected.filter(function (s) { return used[s.title]; });
      return (contributing.length > 0 ? contributing : selected).map(function (s) {
        return { title: s.title, accessStatus: s.accessStatus, platform: s.platform };
      });
    })(),
    chart: chart
  };
}

/* ----------------------------------------------------------------------------
   Data-aware answers (private)
   -------------------------------------------------------------------------- */

/**
 * How well a numeric series matches the question: value-column words weigh
 * most, then the label column and the tab name. A small fraction breaks ties
 * in favor of columns whose whole name is mentioned.
 */
function scoreSeries_(series, tokens) {
  if (!tokens || tokens.length === 0) return 0;

  const valueName = normalizeForSearch(series.valueColumn);
  const labelName = normalizeForSearch(series.labelColumn);
  const tabName = normalizeForSearch(series.tab);
  const valueWords = valueName.split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3; });

  let valueHits = 0;
  let score = 0;
  tokens.forEach(function (t) {
    if (valueName.indexOf(t) !== -1) { score += 3; valueHits++; }
    if (labelName.indexOf(t) !== -1) score += 1;
    if (tabName.indexOf(t) !== -1) score += 0.5;
  });
  return score + (valueWords.length > 0 ? valueHits / valueWords.length : 0);
}

/** Picks the numeric series that best answers the question across all readable sources. */
function findBestSeries_(sources, tokens) {
  let best = null;
  sources.forEach(function (source) {
    if (source.accessStatus !== CONFIG.SOURCE_ACCESS.ACCESSIBLE) return;
    (source.numericTables || []).forEach(function (series) {
      const score = scoreSeries_(series, tokens) + Math.min(scoreSourceRelevance_(source, tokens), 20) / 100;
      if (!best || score > best.score) best = { source: source, series: series, score: score };
    });
  });
  return best && best.score >= 3 ? best : null;
}

/** Bar chart for one series, with a unit guessed from how the values are displayed. */
function buildSeriesChart_(sourceTitle, series) {
  const shown = series.data.map(function (d) { return String(d.display || ''); });
  let unit = '';
  if (shown.every(function (v) { return /%\s*$/.test(v); })) unit = '%';
  else if (shown.every(function (v) { return /^\s*\$/.test(v); })) unit = 'USD';

  return {
    title: sourceTitle + ': ' + series.valueColumn + ' by ' + series.labelColumn,
    type: 'bar',
    labels: series.data.map(function (d) { return d.label; }),
    values: series.data.map(function (d) { return d.value; }),
    unit: unit
  };
}

/**
 * Answers "which is highest / lowest" and "how many per X" questions directly
 * from a numeric table. Returns { text, chart } or null when no table matches.
 */
function answerFromNumericSeries_(normalizedQuestion, tokens, sources) {
  const match = findBestSeries_(sources, tokens);
  if (!match) return null;

  const series = match.series;
  const points = series.data;
  const wantsHighest = /\b(best|highest|top|most|largest|biggest|greatest|maximum|max)\b/.test(normalizedQuestion);
  const wantsLowest = /\b(worst|lowest|least|smallest|bottom|fewest|minimum|min)\b/.test(normalizedQuestion);

  const header = '📊 **' + series.valueColumn + ' by ' + series.labelColumn + '** (from **' + match.source.title + '**)';
  const fmt = function (p) { return p.label + ': **' + (p.display || p.value) + '**'; };
  let text;

  if (wantsHighest || wantsLowest) {
    const ranked = points.slice().sort(function (a, b) { return wantsLowest && !wantsHighest ? a.value - b.value : b.value - a.value; });
    const winner = ranked[0];
    text = header + '\nThe ' + (wantsLowest && !wantsHighest ? 'lowest' : 'highest') + ' is **' + winner.label + '** (' + (winner.display || winner.value) + ').' +
      '\n' + ranked.slice(0, 8).map(function (p, i) { return (i + 1) + '. ' + fmt(p); }).join('\n');
  } else {
    text = header + '\n' + points.slice(0, 12).map(function (p) { return '• ' + fmt(p); }).join('\n');
  }

  text += '\n_Source: ' + match.source.platform + ' • Maintainer: ' + (match.source.maintainer || 'N/A') + '._';
  return { text: text, chart: buildSeriesChart_(match.source.title, series), sourceTitle: match.source.title };
}

/* ----------------------------------------------------------------------------
   Search helpers (shared with the Gemini context builder)
   -------------------------------------------------------------------------- */

/** Lowercase, accent-free keywords of at least 3 letters, without stopwords. */
function extractSearchTokens_(question) {
  return normalizeForSearch(question)
    .split(/[^a-z0-9]+/)
    .filter(function (t) { return t.length >= 3 && STOPWORDS_.indexOf(t) === -1; });
}

/** Title matches weigh most, then catalog metadata, then the body text. */
function scoreSourceRelevance_(source, tokens) {
  if (!tokens || tokens.length === 0) return 0;

  const title = normalizeForSearch(source.title);
  const meta = normalizeForSearch([source.category, source.subcategory, source.description, source.maintainer, source.tags].join(' '));
  const body = normalizeForSearch((source.text || '').slice(0, 6000));

  let score = 0;
  tokens.forEach(function (token) {
    if (title.indexOf(token) !== -1) score += 10;
    if (meta.indexOf(token) !== -1) score += 4;
    if (body.indexOf(token) !== -1) score += 2;
  });
  return score;
}

/** Up to maxSnippets lines of the text that mention the most keywords. */
function extractRelevantSnippets_(text, tokens, maxSnippets) {
  if (!text) return [];

  const lines = String(text)
    .split(/\r?\n/)
    .map(normalizeText)
    .filter(function (l) { return l.length >= 12 && l.indexOf('[Tab:') !== 0; });

  if (!tokens || tokens.length === 0) {
    return lines.slice(0, maxSnippets).map(function (l) { return l.slice(0, 220); });
  }

  return lines
    .map(function (line) {
      const normalized = normalizeForSearch(line);
      const hits = tokens.filter(function (t) { return normalized.indexOf(t) !== -1; }).length;
      return { line: line, hits: hits };
    })
    .filter(function (item) { return item.hits > 0; })
    .sort(function (a, b) { return b.hits - a.hits; })
    .slice(0, maxSnippets)
    .map(function (item) { return item.line.slice(0, 240); });
}
