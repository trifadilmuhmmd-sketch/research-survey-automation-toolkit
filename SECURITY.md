# Security & Privacy Policy

## Security Posture (v0.1.0)

Research Survey Automation is designed for academic and field survey data collection with defense-in-depth defaults:

1. **Minimal OAuth Scopes (`src/appsscript.json`):** Requests only `forms`, `spreadsheets`, and `script.scriptapp`. Does **not** request `drive`, `gmail`, or `script.external_request`.
2. **Secure Form Defaults:** Forms are created unpublished (`isPublished=false`), not accepting responses (`acceptingResponses=false`), with `collectEmail=false`, `isQuiz=false`, `allowResponseEdits=false`, and `shuffleQuestions=false`.
3. **Log Sanitization:** `RSAConfig.sanitizeLogPayload()` enforces a strict metadata whitelist (`stage`, `fieldCode`, `itemId`, `formResponseId`, `autoRid`, `reasonCode`, `status`, `count`) so respondent answers are never written to `Logger`, `AUDIT_LOG`, `QC_LOG`, or `REASONS`.
4. **Spreadsheet Formula Injection Protection:** `RSASheetsBuilder.sanitizeCellForSheet()` neutralizes leading `=`, `+`, `-`, `@`, `\t`, and `\r` characters with a leading single quote (`'`) without altering visible respondent text.
5. **Deduplication Privacy Hardening:** Exact deduplication uses technical `FORM_RESPONSE_ID` only. Non-cryptographic FNV-1a response pattern matching is **disabled by default** (`enablePatternMatching: false`) and must not be treated as cryptographic anonymization. Automatic deletion of soft duplicates is strictly prohibited.
6. **Stage Isolation:** `PILOT` and `MAIN` use isolated `ScriptProperties` namespaces, separate Form/Spreadsheet assets, and `CONFIG.STAGE` pre-write guards.

---

## Operator Responsibilities & Known Security Boundaries

- **Google Drive ACLs Are Mandatory:** Sheet warning protection (`RAW`) prevents accidental edits only — it does **not** restrict read access. Always enforce strict Google Drive sharing permissions on survey spreadsheets.
- **Quasi-Identifier Risk:** Combinations of demographic fields and free-text answers can still re-identify participants even without email collection. Perform ethics/privacy review before sharing any dataset.
- **Automated Scanner Limitation:** `scripts/scan_privacy.js` is a defensive guardrail only and cannot guarantee absence of all secret or privacy leaks; human review is mandatory before every commit or release.

---

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities or suspected data/PII exposure.

Instead, report vulnerabilities privately via **GitHub Private Security Advisories** on the repository (`Security` tab → `Report a vulnerability`). Include:
- Affected file(s) and function(s),
- Reproduction steps using **synthetic data only**,
- Expected vs. actual security impact.
