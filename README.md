# Research Survey Automation Toolkit

> **Release:** `v0.1.0`  
> **License:** [MIT License](LICENSE) — `Copyright (c) 2026 Muh Tri Fadil`

A domain-agnostic, schema-driven, privacy-first toolkit for automating **Google Forms** and **Google Sheets** research survey workflows. Built in pure JavaScript (`.gs`) compatible with **Google Apps Script V8** and **Node.js** with **zero external runtime dependencies**.

---

## Key Features

- **Declarative Survey Schema (`SurveySchema v1.0`):** Define sections, question types (`TEXT`, `PARAGRAPH_TEXT`, `MULTIPLE_CHOICE`, `CHECKBOX`, `LIST`, `SCALE`, `DATE`), validations, conditional branching, missing-value codes, and EN/ID localization in JSON.
- **Secure-by-Default Google Forms Builder:** Provisions unpublished forms (`acceptingResponses=false`, `collectEmail=false`, `isQuiz=false`, `allowResponseEdits=false`, `shuffleQuestions=false`), compiles native `PageBreakItem.setGoToPage()` branching, and maps immutable `{ itemId -> fieldCode }` bindings.
- **15-Tab Normalized Google Sheets Builder:** Idempotently creates `RAW`, `REGISTRY`, `SCREEN_LOG`, `ITEM_MAP`, `REASONS`, `QC_LOG`, `CLEAN`, `MULTI`, `ROUTES`, `UNIQUE`, `MONITOR`, `REPORT`, `CONFIG`, `AUDIT_LOG`, and `CODEBOOK` with formula-injection neutralization and EN (`,`) / ID (`;`) locale support.
- **Crash-Safe Synchronization & Recovery:** `LockService` serialization, append-only `RAW` storage, exact technical `FORM_RESPONSE_ID` deduplication, `RAW <-> REGISTRY <-> SCREEN_LOG` reconciliation, and post-write verified checkpoints.
- **Automated Quality Control & Statistical Preparation:** Mutually exclusive QC classifications with traceable reason codes, orphan-branch cleanup in `CLEAN` (while preserving `RAW` untouched), automated `CODEBOOK`, wide/long transformations, and descriptive statistics that strictly exclude negative missing codes (`-99`, `-98`, `-96`, `-95`).
- **Privacy & Security Hardening:** Minimal 3-scope OAuth manifest (`forms`, `spreadsheets`, `script.scriptapp`), zero respondent answer text in logs, and response pattern matching disabled by default.

---

## Verification Status

| Scope | Status | Details |
| --- | :-: | --- |
| Offline Core & Integration Suite | **PASS (`83 PASS, 0 FAIL`)** | 12 suites covering config, schema, validation, dedup, QC, stats, mock runtime, crash recovery, formula injection, privacy sentinels, and GAS-V8 VM bundle smoke tests. |
| Schema Foundation Suite | **PASS (`9 PASS, 0 FAIL`)** | Contract & negative schema checks on synthetic EN and ID examples. |
| Privacy & Secret Scanner | **PASS (`0` findings)** | Automated guardrail + positive/negative fixture self-tests (manual review still required). |
| Live Sandbox Pilot — EN (`PILOT` stage) | **USER-REPORTED PASS** | Reported by maintainer on sandbox account: `5` synthetic responses submitted, First Sync `5`, Second Sync `0` (`DEDUP_OK`), QC `OK`, Audit `PASS`. |
| Live Sandbox Pilot — ID (`id_ID`), `MAIN` Stage, Live Triggers, 6-Min Quota Recovery | **NOT TESTED** | Not yet executed on live Google Workspace. |

---

## Quick Start

### 1. Local Offline Testing (Node.js)

```bash
node scripts/build_gas_bundle.js
node tests/run_all_tests.js
node scripts/validate_schema_foundation.js
node scripts/scan_privacy.js
```

### 2. Google Apps Script Sandbox Installation

See [docs/INSTALLATION_GUIDE.md](docs/INSTALLATION_GUIDE.md) for step-by-step zero-CLI copy-paste and `clasp` instructions using the self-contained bundle in `gas_package/`:

- `gas_package/appsscript.json` — V8 manifest with minimal OAuth scopes.
- `gas_package/01_rsa_core_bundle.gs` — Concatenated Core Engine (13 modules).
- `gas_package/02_gas_entrypoint.gs` — `setupPilotSurvey`, `syncPilotResponses`, `runPilotQC`, `syncAndQCPilot`, `runPilotAudit`.
- `gas_package/03_live_pilot_test_data.gs` — 100% synthetic EN/ID schemas and test payloads.
- `gas_package/04_live_pilot_runner.gs` — Sandbox `PILOT`-only EN verification runner.

---

## Repository Structure (Public Release Candidate)

```text
├── .github/workflows/ci.yml   # Automated offline regression & privacy scan CI
├── .gitignore                 # Blocks credentials, .clasp.json, and real datasets
├── docs/INSTALLATION_GUIDE.md # Sandbox installation & pilot guide
├── examples/                  # Synthetic EN & ID SurveySchema v1.0 examples
├── gas_package/               # Self-contained Google Apps Script bundle
├── scripts/                   # Bundle builder, schema foundation & privacy scanner
├── src/                       # Modular pure-JS .gs source & appsscript.json
├── tests/                     # Offline mock runtime, synthetic fixtures & test suites
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE
├── README.md
└── SECURITY.md
```

---

## Security & Privacy

Read [SECURITY.md](SECURITY.md) before deploying. Sheet warning protection on `RAW` is **not** a substitute for strict Google Drive access control lists (ACLs). Never commit real participant data, `.clasp.json`, or credentials.

## License

Licensed under the **MIT License** — see [LICENSE](LICENSE) (`Copyright (c) 2026 Muh Tri Fadil`).
