/**
 * Central configuration for the Dashboards & Docs Portal.
 *
 * Every string the backend compares against (sheet names, column headers,
 * status values, internal status codes) lives here, so the data schema is
 * defined in exactly one place and the UI language can change without
 * touching the logic.
 */
const CONFIG = {
  PORTAL_TITLE: 'Dashboards & Docs Portal',
  ORGANIZATION_NAME: 'Example Company',
  DEFAULT_TIMEZONE: 'UTC',
  DATE_FORMAT: 'yyyy-MM-dd HH:mm',

  /** Tabs of the master spreadsheet. */
  SHEETS: {
    DASHBOARDS: 'Dashboards',
    DOCUMENTS: 'Documents',
    ACCESS_REQUESTS: 'Access Requests'
  },

  /** Catalog taxonomy. */
  CATEGORIES: {
    OPERATIONS: 'General Operations',
    PLANNING: 'Indicators & Planning',
    MANUALS: 'Manuals & Processes'
  },
  DEFAULT_CATEGORY: 'General',
  SUBCATEGORY_ANNUAL_GOALS: 'Annual Goals',

  /** Alternative spellings accepted in the sheet, mapped to the canonical value. */
  CATEGORY_ALIASES: {
    'manuals and processes': 'Manuals & Processes',
    'manuals & process': 'Manuals & Processes'
  },
  SUBCATEGORY_ALIASES: {
    'annual goals': 'Annual Goals',
    'annual goal': 'Annual Goals',
    'goals': 'Annual Goals'
  },

  /** Column headers of the "Dashboards" and "Documents" tabs. */
  COLUMNS: {
    TITLE: 'Title',
    CATEGORY: 'Category',
    SUBCATEGORY: 'Subcategory',
    TYPE: 'Type',
    DESCRIPTION: 'Description',
    LINK: 'Link',
    IMAGE: 'Image',
    SOURCE_SHEET: 'Source Sheet',
    REFRESH: 'Refresh',
    MAINTAINER: 'Maintainer',
    STATUS: 'Status',
    KEYWORDS: 'Keywords',
    CODE_LINK: 'Code Link',
    OWNER_EMAIL: 'Owner Email',
    CODE_ACCESS: 'Code Access'
  },

  /** Values for the catalog "Status" column. */
  ITEM_STATUS: {
    UP_TO_DATE: 'Up to date',
    UNDER_REVIEW: 'Under review'
  },
  DEFAULT_REFRESH: 'Daily',

  /** Column headers of the "Access Requests" tab, in sheet order. */
  REQUEST_HEADERS: [
    'Token',
    'Requested At',
    'Dashboard',
    'Requester',
    'Requester Email',
    'Owner Email',
    'Status',
    'Justification',
    'Answered At'
  ],

  /** Zero-based positions of the Access Requests columns (matches REQUEST_HEADERS). */
  REQUEST_COL: {
    TOKEN: 0,
    REQUESTED_AT: 1,
    DASHBOARD: 2,
    REQUESTER: 3,
    REQUESTER_EMAIL: 4,
    OWNER_EMAIL: 5,
    STATUS: 6,
    JUSTIFICATION: 7,
    ANSWERED_AT: 8
  },

  /** Lifecycle of an access request. */
  REQUEST_STATUS: {
    PENDING: 'Pending',
    APPROVED: 'Approved',
    DENIED: 'Denied',
    EXPIRED: 'Expired'
  },

  /** Allowed values and limits when a user registers a new catalog item from the UI. */
  MATERIAL: {
    TARGET: { DASHBOARD: 'DASHBOARD', DOCUMENT: 'DOCUMENT' },
    REFRESH_OPTIONS: ['Daily', 'Real Time', 'Weekly', 'Monthly', 'On Demand'],
    DOCUMENT_TYPES: ['Google Docs', 'Google Sheets', 'Google Slides', 'Document'],
    MAX_TITLE: 120,
    MAX_NAME: 100,
    MAX_DESCRIPTION: 500,
    MAX_TAGS: 200,
    MAX_URL: 500
  },

  /** Rules for code-access requests. */
  ACCESS: {
    REQUEST_TTL_DAYS: 7,
    MAX_PENDING_PER_USER: 10,
    MAX_JUSTIFICATION_CHARS: 500,
    LOCK_TIMEOUT_MS: 10000
  },

  /** What the "View code" button shows for the current user (sent to the front end). */
  CODE_ACCESS_STATE: {
    ALLOWED: 'ALLOWED',
    PENDING: 'PENDING',
    NO_PERMISSION: 'NO_PERMISSION',
    DISABLED: 'DISABLED'
  },

  /** Which portal the user is browsing (sent to the front end). */
  PORTAL_MODE: {
    DASHBOARDS: 'DASHBOARDS',
    DOCUMENTS: 'DOCUMENTS'
  },

  /** How the assistant can read a catalog item for the current user. */
  SOURCE_ACCESS: {
    ACCESSIBLE: 'ACCESSIBLE',
    EXTERNAL: 'EXTERNAL',
    NO_PERMISSION: 'NO_PERMISSION'
  },

  /**
   * Links starting with this prefix point to a tab inside the master
   * spreadsheet instead of a Google file. It lets the public demo run
   * entirely on sample data, with no real Docs or Sheets behind it.
   */
  INTERNAL_LINK_PREFIX: 'internal:',

  /** Script / user property keys. */
  PROPS: {
    GEMINI_API_KEY: 'ASSISTANT_GEMINI_API_KEY',
    VERTEX_PROJECT_ID: 'ASSISTANT_VERTEX_PROJECT_ID',
    VERTEX_LOCATION: 'ASSISTANT_VERTEX_LOCATION',
    GEMINI_MODELS: 'ASSISTANT_GEMINI_MODELS',
    CACHE_VERSION: 'ASSISTANT_CACHE_VERSION',
    DEMO_MODE: 'PORTAL_DEMO_MODE'
  },

  /** Private per-user notes. Each note is its own property (a property value is capped at 9 KB). */
  NOTES: {
    KEY_PREFIX: 'PORTAL_NOTE_',
    MAX_CHARS: 2500,
    MAX_COUNT: 300,
    MAX_KEY_CHARS: 200
  },

  /**
   * Deployment profile. The corporate profile is "Execute as: user accessing
   * the web app", where every read uses the visitor's own permissions. The
   * public demo is "Execute as: me, access: anyone", where visitors are
   * anonymous and everything would run with the owner's permissions, so
   * demo mode makes the portal read-only and limits the assistant to the sample tabs.
   * Turn it on without editing code by setting the script property
   * PORTAL_DEMO_MODE to "true" (or flip DEMO_MODE below).
   */
  DEPLOYMENT: {
    DEMO_MODE: false,
    READ_ONLY_MESSAGE: 'This is the public demo, so this action is disabled. The corporate version supports it.'
  },

  /** Web app behaviour. */
  WEB: {
    /**
     * false (default): the portal cannot be framed by other sites, which blocks
     * clickjacking. Set to true only if you embed it, for example in Google Sites.
     */
    ALLOW_EMBEDDING: false
  },

  /** Shown when the signed-in account cannot be identified. */
  DEFAULT_USER: { name: 'Colleague', shortName: 'Colleague', initials: 'CO' },

  /** Ask AI, the assistant. */
  ASSISTANT: {
    NAME: 'Ask AI',
    PORTAL_NAMES: {
      DASHBOARDS: 'Dashboards Portal',
      DOCUMENTS: 'Docs Portal'
    },
    SHORT_NAMES: { DASHBOARDS: 'Dashboards Portal', DOCUMENTS: 'Docs Portal' },
    ENGINE: { GEMINI: 'GEMINI', VERTEX: 'VERTEX', NATIVE: 'NATIVE' }
  },

  /** AI assistant tuning. */
  AI: {
    GEMINI_ENDPOINT: 'https://generativelanguage.googleapis.com/v1beta/models/',
    MAX_QUESTION_CHARS: 1000,
    MAX_ANSWER_CHARS: 6000,
    MAX_CHART_POINTS: 12,
    RATE_LIMIT_MAX: 8,
    RATE_LIMIT_WINDOW_SECONDS: 60,
    // Google retires and restricts models over time. These are the defaults; override them without
    // touching code by setting the script property ASSISTANT_GEMINI_MODELS (comma-separated), and use
    // debugGeminiModels() to see which models your key can call.
    GEMINI_MODELS: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    VERTEX_MODEL: 'gemini-3.8-flash',
    VERTEX_DEFAULT_LOCATION: 'us-central1',
    TEMPERATURE: 0.15,
    MAX_OUTPUT_TOKENS: 8192,   // reasoning models spend part of this budget before writing the answer
    HISTORY_TURNS: 6,
    HISTORY_QUESTION_CHARS: 1200,
    HISTORY_ANSWER_CHARS: 2000,
    CONTEXT_CHAR_LIMIT: 46000,
    PER_SOURCE_MIN_CHARS: 1200,
    PER_SOURCE_MAX_CHARS: 9000,
    CACHE_TTL_SECONDS: 600,
    CACHE_MAX_ENTRY_CHARS: 90000
  },

  /** Caps applied when reading Docs / Sheets so the prompt stays small. */
  READ_LIMITS: {
    TEXT_CHARS: 14000,
    SHEET_TABS: 4,
    SHEET_ROWS: 75,
    SHEET_COLS: 18,
    DOC_TABLES: 6,
    DOC_TABLE_ROWS: 40
  },

  /** Header colors used when the script creates tabs. */
  STYLE: {
    HEADER_DARK: '#050505',
    HEADER_DOCS: '#1E293B',
    HEADER_TEXT: '#FFFFFF'
  }
};
