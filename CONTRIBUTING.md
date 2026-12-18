# Contributing to Research Survey Automation

Thank you for your interest in contributing. This project prioritizes **data integrity**, **respondent privacy**, **zero runtime dependencies**, and **deterministic offline testability**.

---

## Ground Rules

1. **Domain-Agnostic Only:** All core modules under `src/core/` must remain generic and driven by `SurveySchema v1.0`. Never hardcode study-specific wording, institutional names, or private research logic.
2. **Synthetic Data Only:** Never commit real participant responses, `.csv`/`.xlsx`/`.sav` exports, live Google Form/Sheet URLs, `.clasp.json`, or credentials. All test fixtures must be 100% invented and placed under `tests/fixtures/synthetic_*.json` or `tests/fixtures/live_pilot_synthetic_*.json`.
3. **Pure JavaScript (GAS V8 + Node.js):** Keep `src/core/**/*.gs` free of external runtime dependencies and compatible with both Google Apps Script V8 global concatenation (`var RSA<Module> = (function () { ... })();`) and Node.js CommonJS offline tests.
4. **No Silent Data Loss & No Auto-Deletion:** Preserve `RAW` responses append-only; never auto-delete responses based on answer similarity.

---

## Required Local Checks Before Opening a Pull Request

Every change must rebuild the GAS bundle (if `src/` changed) and pass all offline checks with `0 FAIL` and `0` privacy findings:

```bash
node scripts/build_gas_bundle.js
node tests/run_all_tests.js
node scripts/validate_schema_foundation.js
node scripts/scan_privacy.js
```

## Pull Request Checklist

- [ ] Added or updated unit/integration/regression tests for all changed behavior.
- [ ] Did not weaken or delete existing assertions.
- [ ] Verified zero respondent answer text appears in `Logger`, `AUDIT_LOG`, `QC_LOG`, or `REASONS`.
- [ ] Verified `src/appsscript.json` keeps minimal OAuth scopes (`forms`, `spreadsheets`, `script.scriptapp`).
- [ ] Updated `CHANGELOG.md` and documentation if public contracts or entrypoints changed.
- [ ] Reviewed changes manually for accidental PII or secrets (automated scanning is a guardrail only).

## Versioning

This project follows [Semantic Versioning](https://semver.org/) (`MAJOR.MINOR.PATCH`). Breaking changes to `SurveySchema` or public GAS entrypoints require a major version increment and migration notes.
