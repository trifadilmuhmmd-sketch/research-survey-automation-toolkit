# Google Apps Script Sandbox Installation Guide (MVP v0.1.0)

> **Warning:** Run this pilot **only** in a dedicated non-production Google account using **100% synthetic test responses**. Never use real participant data during sandbox verification.

## Package Contents (`gas_package/`)

| File | Role |
| --- | --- |
| `appsscript.json` | V8 runtime manifest with minimal OAuth scopes (`forms`, `spreadsheets`, `script.scriptapp`). |
| `01_rsa_core_bundle.gs` | Concatenated Core Engine (13 pure-JS modules, zero dependencies). |
| `02_gas_entrypoint.gs` | Top-level functions: `setupPilotSurvey`, `syncPilotResponses`, `runPilotQC`, `syncAndQCPilot`, `runPilotAudit`. |
| `03_live_pilot_test_data.gs` | Embedded 100% synthetic EN/ID schemas and live test case payloads. |

---

## Option A — Zero-CLI Copy-Paste (Recommended for Sandbox Pilot)

1. Open [script.google.com](https://script.google.com) on a **sandbox Google account** and click **New project**.
2. Open **Project Settings** (gear icon) and enable **Show "appsscript.json" manifest file in editor**.
3. Replace the contents of `appsscript.json` with `gas_package/appsscript.json` and save.
4. Create three script files and paste their matching contents from `gas_package/`:
   - `01_rsa_core_bundle.gs`
   - `02_gas_entrypoint.gs`
   - `03_live_pilot_test_data.gs`
5. Delete the default empty `Code.gs` file and save all files.

## Option B — Local `clasp` Push (Optional, Developer Workflow)

*(Not executed during offline preparation; run manually only when authorized for Phase 03B.)*
```powershell
clasp login
clasp create --title "RSA Sandbox Pilot v0.1.0" --type standalone --rootDir ./gas_package
clasp push
```

---

## Step-by-Step Sandbox Smoke Test

1. **Setup (`PILOT` stage):** In the Apps Script editor, select `setupPilotSurvey` and click **Run**.
   - Approve only the 3 minimal OAuth permissions (`Forms`, `Spreadsheets`, `ScriptApp`).
   - Verify the execution log returns `ok: true`, a `formId`, a `spreadsheetId`, and `formulaErrors: 0`.
   - Confirm in Google Drive that the created Form is **unpublished**, **not accepting responses**, and **does not collect email**.
2. **Submit Synthetic Test Responses:**
   - Temporarily enable responses on the sandbox `PILOT` Form.
   - Submit the 5 synthetic cases from `tests/fixtures/live_pilot_synthetic_cases.json` (including consent decline, under-18 exit, optional skip, exclusive checkbox conflict, and `=1+1` in `SUGGESTION`).
   - Turn off accepting responses again.
3. **Sync & QC:** Run `syncAndQCPilot` (or run `syncPilotResponses` followed by `runPilotQC`).
   - Verify `RAW` has all submitted rows intact, `=1+1` is stored as literal text (not evaluated to `2`), `REGISTRY`/`SCREEN_LOG` match `RAW` 1:1, and `CLEAN`/`QC_LOG`/`REASONS`/`UNIQUE`/`CODEBOOK` are populated.
4. **Audit:** Run `runPilotAudit`.
   - Confirm `ok: true`, `integrity.valid: true`, `formulaErrorScan.clean: true`, `privacyChecks.collectsEmail: false`, and zero respondent answers in `AUDIT_LOG` or Execution Logs.
5. **Indonesian Locale Test (Optional):** Run `setupPilotSurvey('id')` in a fresh project (or after clearing `ScriptProperties`) to verify `id_ID` semicolon (`;`) formulas live.

## Security Reminder

- Sheet warning protection on `RAW` is an operational guardrail only — always enforce strict **Google Drive sharing permissions (ACLs)** on survey spreadsheets.
- Keep `PILOT` and `MAIN` completely separate.
