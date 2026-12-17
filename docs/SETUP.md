# Setup guide

This guide takes you from the sample workbook to the running web app: create the spreadsheet,
push the code with clasp, check the backend from the Apps Script editor, then deploy the web UI.

## 1. Create the spreadsheet

1. Upload `sample-data/Sample_Portal_Workbook.xlsx` to Google Drive.
2. Open it and choose **File > Save as Google Sheets**. Formulas recalculate on their own.
3. In the new Google Sheet, open **Extensions > Apps Script**. The script must be created from
   here: the code uses `getActiveSpreadsheet()`, so it has to be *bound* to this spreadsheet.
4. In the Apps Script editor open **Project Settings** and copy the **Script ID**.

## 2. Push the code with clasp

```bash
npm install -g @google/clasp
clasp login
```

Turn on the Apps Script API at <https://script.google.com/home/usersettings>, then:

```bash
cp .clasp.json.example .clasp.json     # paste your Script ID inside
clasp push                              # answer "y" when asked to overwrite the manifest
```

`clasp push` uploads everything in `src/`, including `appsscript.json` (OAuth scopes and the
web app defaults).

## 3. First checks in the editor

Reload the spreadsheet: a **Dashboards & Docs Portal** menu appears. Then, in the Apps Script
editor, run these functions and read the **Execution log**. The first run asks you to authorize
the scopes listed in `appsscript.json`.

| Function | What it proves |
|---|---|
| `debugPortal` | The catalog loads and each dashboard shows the right code-access state. |
| `debugAssistant` | The AI assistant reads the sample data and answers (native engine until a key is set). |
| `debugAssistantDocuments` | The documentation mode works. |

## 3b. Open the web app

1. In the Apps Script editor choose **Deploy > New deployment > Web app**.
2. Set **Execute as: User accessing the web app** and **Who has access: Only myself** while you test.
3. Deploy, authorize when asked, and open the **Web app URL**.
4. You should see the **Dashboards Portal** home with 7 mapped items. Open a card, ask Ask AI
   "Which region has the best recovery rate?", and switch to the **Docs Portal** by clicking the
   word "Dashboards" in the heading.

Each time you change the code, run `clasp push` and then **Deploy > Manage deployments > Edit** and
pick **New version**, otherwise the web app keeps serving the previous code.

## 4. Optional: turn on the AI

Without a key, Ask AI answers with the **native engine**: it reads the tables and documents you can
open and computes the answer itself, with no language model involved. With a Gemini key it uses the
model for open-ended questions, still limited to the same authorized sources, and falls back to the
native engine whenever the AI service fails.

1. Create an API key in Google AI Studio (<https://aistudio.google.com/apikey>). Check the current
   limits and terms there, and never paste the key in a chat, a file or the repository.
2. In the spreadsheet menu choose **Set AI assistant Gemini API key** and paste it. It is stored in
   the script properties on the server, never in the sheet or the browser.
3. In the Apps Script editor run `debugGeminiModels`. It lists the models your key can call and marks
   which of the configured ones are `AVAILABLE`. Google retires and restricts models over time, so if
   they are `NOT LISTED`, open **Project Settings > Script properties**, add
   `ASSISTANT_GEMINI_MODELS` with names taken from that list (comma-separated, best first).
4. Run `debugAssistant`. The log should show `"engine": "GEMINI"` and `"usedFallback": false`.
   If it shows `NATIVE` with `usedFallback: true`, the execution log has a line starting with
   `Gemini request failed with HTTP ...` that says why.
5. In the web app, answers produced by the model carry the **Gemini AI** tag; native answers carry
   **Direct Analysis**.

Questions are limited to 8 per minute per user. Vertex AI is also supported
(**Set AI assistant Vertex AI project**) and needs the
`https://www.googleapis.com/auth/cloud-platform` scope added to `appsscript.json`.

Privacy: with Gemini enabled, the text of the sources the user can read is sent to Google to answer
the question. That is fine for the sample data; check your organization's rules before enabling it
on real data.

## 5. Choose a deployment profile

Both profiles use the same code. Create the web app with **Deploy > New deployment > Web app**.

| | Corporate | Public demo |
|---|---|---|
| Execute as | **User accessing the web app** | **Me** |
| Who has access | Your organization | Anyone |
| Identity | Real, from the Google account | Anonymous |
| The assistant reads | Whatever each person can open | Only the `internal:` sample tabs |
| Writes (requests, notes) | Enabled | Disabled |
| Script property | none | `PORTAL_DEMO_MODE` = `true` |

For a public demo, use a **separate copy** of the spreadsheet and script, set `PORTAL_DEMO_MODE`
to `true` in **Project Settings > Script properties**, and keep it free of real data. In demo mode
everything runs with the owner's permissions, so the portal refuses to read anything outside the
sample tabs and never calls the AI service.

## 6. What to verify in the real environment

The automated tests run on a mock of the Apps Script services, so these need a manual check:

- [ ] A user without access to a Doc gets `NO_PERMISSION` for it, and the assistant does not quote it.
- [ ] `Session.getActiveUser().getEmail()` returns the visitor's email in the corporate profile.
- [ ] Requesting code access writes a row in **Access Requests** and emails the owner.
- [ ] The review link opens only for the owner, and Approve updates **Code Access**.
- [ ] Opening a menu action from the web app fails with "only available from the spreadsheet menu".
- [ ] Dashboards built from an `internal:` tab open the right tab in the preview.
- [ ] Forced AI failure (wrong key) falls back to the native engine.
- [ ] Demo profile: the page opens without sign-in and writes are refused.

## Security model in one paragraph

In the corporate profile every read runs with the visitor's own permissions, so the assistant can only see
what that person can already open. Every person needs access to the master spreadsheet, so the
**Code Link** column is readable by anyone who can open it: the real protection of a dashboard's code
is the permission on the code file itself. The portal controls the interface and keeps a record of
approvals. Anyone with *edit* access to the spreadsheet can change that record directly, so keep edit
access limited to the people who maintain the catalog.
