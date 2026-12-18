# Changelog

All notable changes to **Research Survey Automation** are documented in this file.  
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/).

---

## [0.1.0] — 2026-12-18

### Added
- **MIT License (`LICENSE`):** Official open-source release licensed under the MIT License (`Copyright (c) 2026 Muh Tri Fadil`).
- **Core Configuration Engine (`src/core/config/config_engine.gs`):** Registry, secure defaults, SemVer management, environment guardrails, `PILOT`/`MAIN` stage isolation, EN/ID i18n, and whitelisted log sanitization.
- **Schema Validation Engine (`src/core/schema/schema_validator.gs`):** Two-layer validation separating a documented 12-keyword JSON Schema Draft 2020-12 contract subset from survey business rules (unique `fieldCode`/`sectionId`, DFS circular branching detection, native GAS branching guards, exclusive options, missing-value policy, privacy defaults).
- **Data Validation Engine (`src/core/validation/data_validator.gs`):** Text, numeric, single-choice, checkbox, and strict ISO date validation; branch path resolution; orphan detection; missing-value classification (`-98`, `-99`, `-96`, `-95`); raw answer preservation.
- **Duplicate Detection Engine (`src/core/dedup/dedup_engine.gs`):** Exact `FORM_RESPONSE_ID` deduplication, deterministic `AUTO_RID` & `AUTO_SESSION_ID`, opt-in soft-flag review, hard prohibition against automatic deletion.
- **Quality Control Engine (`src/core/qc/qc_engine.gs`):** Mutually exclusive QC statuses, orphan cleanup in `CLEAN`, traceable reason codes, analysis eligibility, and QC summary.
- **Statistical Preparation Foundation (`src/core/stats/stats_engine.gs`):** Automatic codebook generation, numeric/categorical encoding, wide/long transformations, and descriptive statistics strictly excluding negative missing codes.
- **Google Forms & 15-Tab Sheets Integration (`src/core/forms/`, `src/core/sheets/`, `src/core/sync/`):** Unpublished Forms Builder, 15-tab Sheets Builder with formula-injection neutralization, EN (`,`) / ID (`;`) Locale Adapter, append-only Sync Engine with `RAW <-> REGISTRY <-> SCREEN_LOG` reconciliation, Crash-Safe Orchestrator (`LockService`, idempotent build, bounded retries), and Automatic QC Integration.
- **GAS Sandbox Bundle (`gas_package/`):** Minimal-scope `appsscript.json`, concatenated `01_rsa_core_bundle.gs`, `02_gas_entrypoint.gs` (`setup`, `sync`, `QC`, `audit`), `03_live_pilot_test_data.gs`, and `04_live_pilot_runner.gs`.
- **Offline Testing & CI:** Independent GAS mock runtime (`tests/mock/gas_mock_runtime.js`), 12 offline test suites (`83 PASS, 0 FAIL`), schema foundation suite (`9 PASS, 0 FAIL`), privacy guardrail scanner (`scripts/scan_privacy.js`), and GitHub Actions CI workflow (`.github/workflows/ci.yml`).
- **Documentation:** English `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CHANGELOG.md`, and `docs/INSTALLATION_GUIDE.md`.

### Security
- Disabled FNV-1a response pattern matching by default (`enablePatternMatching: false`) until privacy risk is evaluated.
- Restricted `appsscript.json` to 3 minimal OAuth scopes (`forms`, `spreadsheets`, `script.scriptapp`).
- Added spreadsheet formula-injection neutralization (`'`), log leak sentinel tests (`PRV-01`, `SEC-03A-01`), and zero external network calls verified across `src/core/`.

### Verification Notes
- **Offline:** `83 PASS, 0 FAIL` (unified suite) + `9 PASS, 0 FAIL` (schema foundation) + `0` privacy scanner findings.
- **Live Sandbox (User-Reported EN `PILOT`):** `5` synthetic responses, First Sync `5`, Second Sync `0` (`DEDUP_OK`), QC `OK`, Audit `PASS`.
- **Not Yet Tested Live:** Indonesian (`id_ID`) live pilot, `MAIN` stage live run, live triggers, and live 6-minute GAS quota crash recovery.
