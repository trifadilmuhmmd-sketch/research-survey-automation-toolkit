/**
 * scripts/scan_privacy.js — Phase 02A Security & Privacy Guardrail Scanner
 * DISCLAIMER: This automated scanner is a defensive guardrail ONLY.
 * Passing this scan does NOT guarantee that all privacy, IP, or security risks have been eliminated.
 * Manual human review is always required before any commit or publication.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SENSITIVE_EXTS = new Set(['.csv', '.tsv', '.xlsx', '.xls', '.sav', '.dta', '.pem', '.key', '.p12', '.env']);
const FORBIDDEN_FILENAMES = new Set(['.clasp.json', '.clasprc.json', 'credentials.json']);

const SECRET_RULES = [
  { id: 'SEC-KEY-GOOGLE', rx: /AIza[0-9A-Za-z\-_]{35}/ },
  { id: 'SEC-KEY-GITHUB', rx: /gh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: 'SEC-KEY-OPENAI', rx: /sk-[A-Za-z0-9]{20,}/ },
  { id: 'SEC-PRIV-KEY',   rx: /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/ },
  { id: 'SEC-LIVE-FORM',  rx: /https?:\/\/(docs\.google\.com\/forms\/d\/|forms\.gle\/)[A-Za-z0-9_\-]+/ },
  { id: 'SEC-LIVE-SHEET', rx: /https?:\/\/docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9_\-]+/ },
  { id: 'SEC-EMAIL',      rx: /[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail)\.[A-Za-z]{2,}/i }
];

function scanDirectory(targetRoot) {
  const findings = [];
  let filesScanned = 0;

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(targetRoot, full);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        filesScanned++;
        const ext = path.extname(entry.name).toLowerCase();
        if (SENSITIVE_EXTS.has(ext)) {
          findings.push({ severity: 'HIGH', rule: 'SENSITIVE_FILE_EXT', file: rel });
        }
        if (FORBIDDEN_FILENAMES.has(entry.name)) {
          findings.push({ severity: 'HIGH', rule: 'FORBIDDEN_FILENAME', file: rel });
        }
        // Skip scanning the scanner's own regex definitions
        if (rel.replace(/\\/g, '/') === 'scripts/scan_privacy.js') continue;
        const text = fs.readFileSync(full, 'utf8');
        for (const r of SECRET_RULES) {
          if (r.rx.test(text)) {
            findings.push({ severity: 'CRITICAL', rule: r.id, file: rel });
          }
        }
      }
    }
  }

  walk(targetRoot);
  return { filesScanned: filesScanned, findings: findings };
}

if (require.main === module) {
  const result = scanDirectory(ROOT);
  console.log('PRIVACY_SCAN_FILES_SCANNED:', result.filesScanned);
  console.log('PRIVACY_SCAN_FINDINGS:', result.findings.length);
  if (result.findings.length > 0) {
    console.log(JSON.stringify(result.findings, null, 2));
    process.exit(1);
  }
  console.log('PRIVACY_SCAN_STATUS: PASS (Guardrail only — manual review still required)');
}

module.exports = {
  scanDirectory: scanDirectory,
  SECRET_RULES: SECRET_RULES,
  SENSITIVE_EXTS: SENSITIVE_EXTS,
  FORBIDDEN_FILENAMES: FORBIDDEN_FILENAMES
};
