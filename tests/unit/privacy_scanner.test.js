/**
 * tests/unit/privacy_scanner.test.js — Positive & Negative Fixture Tests for scan_privacy.js
 * Constructs synthetic positive/negative fixtures strictly in an ephemeral OS temp directory
 * (never leaving fake secrets inside the workspace) and cleans up immediately after assertion.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSuite } = require('../test_harness');
const { scanDirectory } = require('../../scripts/scan_privacy');

function run() {
  const s = createSuite('Privacy Scanner Verification');

  s.test('SCN-01', 'Negative synthetic fixture (clean code & JSON) produces 0 findings', function () {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsa-scan-neg-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'clean_module.gs'), 'var Demo = { ok: true, stage: "PILOT" };\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'synthetic_clean.json'), JSON.stringify({ surveyId: 'DEMO_01', count: 5 }), 'utf8');
      const res = scanDirectory(tmpDir);
      s.assertEqual(res.filesScanned, 2);
      s.assertEqual(res.findings.length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  s.test('SCN-02', 'Positive synthetic fixtures (fake API keys, live URLs, personal email, CSV, .clasp.json) are all detected', function () {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rsa-scan-pos-'));
    try {
      // Construct synthetic test tokens dynamically so static strings never appear verbatim in repo
      const fakeGoogleKey = 'AIza' + '0123456789ABCDEFGHJKLMNOPQRSTUVWXYZ';
      const fakeGhPat = 'ghp' + '_' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345';
      const fakeFormUrl = 'https://' + 'docs.google.com/forms/d/FAKE_SYNTHETIC_FORM_ID_12345/viewform';
      const fakeEmail = 'synthetic.tester' + '@' + 'gmail.com';

      fs.writeFileSync(path.join(tmpDir, 'leak_secrets.txt'), [fakeGoogleKey, fakeGhPat, fakeFormUrl, fakeEmail].join('\n'), 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'export.csv'), 'id,val\n1,2\n', 'utf8');
      fs.writeFileSync(path.join(tmpDir, '.clasp.json'), '{"scriptId":"FAKE"}', 'utf8');

      const res = scanDirectory(tmpDir);
      const rules = res.findings.map(function (f) { return f.rule; });
      s.assert(rules.indexOf('SEC-KEY-GOOGLE') !== -1, 'Must detect Google API key pattern');
      s.assert(rules.indexOf('SEC-KEY-GITHUB') !== -1, 'Must detect GitHub PAT pattern');
      s.assert(rules.indexOf('SEC-LIVE-FORM') !== -1, 'Must detect live Google Form URL');
      s.assert(rules.indexOf('SEC-EMAIL') !== -1, 'Must detect personal email address');
      s.assert(rules.indexOf('SENSITIVE_FILE_EXT') !== -1, 'Must detect .csv data file');
      s.assert(rules.indexOf('FORBIDDEN_FILENAME') !== -1, 'Must detect forbidden .clasp.json file');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  return s.summary();
}

module.exports = { run: run };
