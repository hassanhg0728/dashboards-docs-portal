# Dashboards & Docs Portal

A portal that catalogs a team's dashboards and documents from a Google Sheet, with an **AI assistant that only reads what each user is allowed to open**. Built on Google Apps Script, with an optional Gemini integration and a deterministic fallback engine.

![Home screen of the Dashboards Portal](docs/images/01-home.png)

> All names, numbers and links in this repository are fictional sample data.

## Why this project

Internal dashboards usually live in many tools (Looker Studio, Sheets, Docs) and nobody knows what exists, who owns it or whether it is current. This portal turns one spreadsheet into a searchable catalog and adds an assistant that answers questions about the catalog and the data behind it, without ever showing a person something they could not open themselves.

## Features

- **Two portals from one spreadsheet:** a *Dashboards Portal* and a *Docs Portal* (Google Docs and Sheets), with categories, subcategories, status, owners and refresh frequency.
- **Ask AI:** natural-language questions answered from the sources the signed-in user can read, with ranked answers, charts and cited sources.
  - **Native engine:** reads the tables and computes the answer itself (rankings, lists, charts). Needs no key and is used when no model is configured or the model fails.
  - **Gemini engine (optional):** open-ended questions answered by a model, limited to the same authorized sources.
- **Permission-aware by design:** every read of a Doc or Sheet runs with the visitor's own Google permissions.
- **Code-access workflow:** users request access to a dashboard's source code, the owner gets an email and approves or denies it from a review page.
- **Manage the catalog from the UI:** register a dashboard or document, and let owners flip an item between *Up to date* and *Under review*.
- **Personal space:** favorites, most-visited carousel, private notes, PDF export of the AI conversation, and a day/night switch for the catalog (the hero and the AI assistant mode are always dark).
- **Public demo profile:** a read-only mode where the assistant uses only sample tabs and the native engine, safe to expose to anonymous visitors.

## Screenshots

| | |
|---|---|
| ![Catalog](docs/images/02-catalog.png) **Catalog** with filters, status and owners | ![Details](docs/images/03-details-modal.png) **Details** and code-access button |
| ![Ask AI](docs/images/04-ask-ai.png) **Ask AI** with a ranked answer, chart and sources | ![Docs Portal](docs/images/05-docs-portal.png) **Docs Portal** (blue theme) |
| ![Register](docs/images/06-register-item.png) **Register** a new item | ![Dark catalog](docs/images/07-dark-catalog.png) **Dark theme** on the catalog |

## How it works

```mermaid
flowchart LR
  UI["Browser UI<br/>Index + Styles + Scripts"] -- "google.script.run" --> API["Apps Script backend"]
  API --> Catalog[("Master spreadsheet<br/>Dashboards / Documents / Access Requests")]
  API --> Sources["Docs, Sheets, Drive<br/>read with the viewer's permissions"]
  API -. optional .-> LLM["Gemini API"]
  API --> Mail["Email<br/>access requests"]
```

| Module | Responsibility |
|---|---|
| `Config.gs` | Sheet schema, status codes, limits and AI settings in one place |
| `Portal.gs` | Web app entry point, user profile, private notes |
| `Catalog.gs` | Reads the catalog tabs and computes what each user may do with each item |
| `Materials.gs` | Validated registration of items and owner-checked status changes |
| `Access.gs` | Code-access requests and the owner approval flow |
| `Assistant*.gs` | Ask AI: source collection, native engine, Gemini/Vertex integration |
| `Setup.gs`, `Utils.gs`, `Debug.gs` | Spreadsheet menu, shared helpers, editor-side health checks |
| `Index.html`, `Styles.html`, `Scripts.html` | The single-page UI, split into markup, CSS and JavaScript |

## The AI assistant

1. **Collect** the catalog items the user can see and try to read each underlying Doc, Sheet or tab **with that user's credentials**. A file the user cannot open becomes `NO_PERMISSION` and its content never enters the prompt.
2. **Answer** with the native engine, or with Gemini when a key is configured.
3. **Validate** the model output before it reaches the screen: citations must match real sources, charts must contain real numbers.
4. **Fall back** to the native engine whenever the model is unavailable.

Hardening around the model call:

- The API key lives in script properties and travels in a request header, never in the URL or the logs.
- Source content is treated as **untrusted data**: it is wrapped in tags, angle brackets inside it are neutralized, and the system prompt forbids following instructions found in sources.
- The browser-supplied chat history is capped and rebuilt turn by turn.
- Questions are rate-limited per user (8 per minute).
- Models are configurable (`ASSISTANT_GEMINI_MODELS`) because providers retire models; `debugGeminiModels` lists what a key can call.

## Security model

| Concern | How it is handled |
|---|---|
| Who can read a document through the AI | The web app runs as **the user accessing it**, so Google enforces file permissions |
| Approving code access | Opening the email link changes nothing; a server call checks the signed-in user is the owner, the token is single-use and expires in 7 days |
| Client-supplied data | Every write validates and length-caps its input, accepts only `https://` links, and stores values as plain text so spreadsheet formulas cannot be injected |
| Functions callable from the browser | Helpers are private (`name_`); menu actions refuse to run outside the spreadsheet |
| Concurrent writes | Sheet writes happen under a script lock |
| Public demo | A separate read-only profile: no writes, no AI service, sample tabs only |

Honest limits of this model: every user needs access to the master spreadsheet, so the **Code Link** column is readable by anyone who can open it. The real protection of a dashboard's code is the permission on the code file itself; the portal controls the interface and records approvals. Anyone with *edit* access to the spreadsheet can change that record directly, so keep edit access to the people who maintain the catalog.

## Tests

- **86 unit tests** run the backend code on an in-memory mock of the Apps Script services (`SpreadsheetApp`, `MailApp`, `CacheService`, ...): `npm test`.
- **15 browser scenarios** load the real UI in headless Chromium and connect `google.script.run` to the real backend code on the sample workbook: `npm run test:e2e`. A scenario fails if the UI reads a field the server never sends, so a broken UI/backend contract is caught immediately.
- Behaviour that depends on real Google services (permission errors on a private Doc, `Session.getActiveUser`, email delivery) is covered by the manual checklist in [`docs/SETUP.md`](docs/SETUP.md).

```bash
npm test                 # unit tests, no dependencies
npm install              # installs Playwright
npx playwright install chromium
npm run test:e2e         # browser tests
npm run screenshots      # regenerates docs/images from the real UI
```

## Getting started

Full instructions are in [`docs/SETUP.md`](docs/SETUP.md). In short:

1. Upload `sample-data/Sample_Portal_Workbook.xlsx` to Drive and open it as a Google Sheet.
2. Create the script from **Extensions > Apps Script** (it must be bound to the sheet).
3. Push the code with [clasp](https://github.com/google/clasp): copy `.clasp.json.example` to `.clasp.json`, paste your script ID, run `clasp push`.
4. Deploy it as a web app, **Execute as: User accessing the web app**.
5. Optional: add a Gemini key from the spreadsheet menu, then run `debugGeminiModels` and `debugAssistant`.

## Project structure

```
src/            Apps Script project (backend .gs files and the three UI files)
test/           unit tests, mock runtime and browser tests
  e2e/          Playwright harness, scenarios and screenshot generator
sample-data/    fictional workbook (.xlsx), its JSON export and the exporter
docs/           setup guide and screenshots
```

## Design notes

- **Why Apps Script:** it gives per-user Google permissions, hosting and a spreadsheet "database" with no infrastructure, which is exactly what the permission-aware design needs.
- **Why a native engine next to the model:** the portal stays useful without a key, the public demo cannot burn anyone's quota, and the model's answers have a deterministic baseline to be compared with.
- **Why a mock runtime plus browser tests:** Apps Script cannot be run locally, so the services are mocked once and the UI is tested against the real backend code. This made large refactors (renaming the whole UI to English, around 2,500 identifier occurrences) safe: a type-checker proof that no reference changed meaning, plus layout and visible-text comparisons before and after.

## Roadmap

- [ ] Public demo deployment (read-only profile)
- [ ] Databricks version: catalog in Delta tables, permissions with Unity Catalog, natural-language queries over curated tables, evaluation set for answer accuracy
- [ ] Optional: grant Drive access to the code file when the owner approves a request

## License

MIT, see [`LICENSE`](LICENSE).
