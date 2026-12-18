/**
 * tests/run_all_tests.js — Unified Offline Test Runner (Phase 02B)
 * Executes all unit, integration, privacy, negative, and regression suites with zero dependencies.
 */
'use strict';

require('./test_harness');

const suites = [
  require('./unit/config_engine.test'),
  require('./unit/schema_validator.test'),
  require('./unit/data_validator.test'),
  require('./unit/dedup_engine.test'),
  require('./unit/qc_engine.test'),
  require('./unit/stats_engine.test'),
  require('./unit/mock_runtime.test'),
  require('./unit/privacy_scanner.test'),
  require('./integration/e2e_and_security.test'),
  require('./integration/forms_and_sheets.test'),
  require('./integration/sync_and_recovery.test'),
  require('./integration/mvp_bundle.test')
];

let totalPass = 0;
let totalFail = 0;
const suiteSummaries = [];

for (let i = 0; i < suites.length; i++) {
  const res = suites[i].run();
  suiteSummaries.push({
    suite: res.suite,
    pass: res.pass,
    fail: res.fail,
    total: res.total
  });
  totalPass += res.pass;
  totalFail += res.fail;

  console.log('\n=== ' + res.suite + ' (' + res.pass + '/' + res.total + ' PASS) ===');
  for (let j = 0; j < res.results.length; j++) {
    const r = res.results[j];
    const suffix = r.error ? ' :: ' + r.error : '';
    console.log(r.status + ' | ' + r.id + ' | ' + r.description + suffix);
  }
}

console.log('\n======================================================');
console.log('CORE_ENGINE_TEST_SUMMARY:', JSON.stringify({
  SUITES: suiteSummaries.length,
  TOTAL: totalPass + totalFail,
  PASS: totalPass,
  FAIL: totalFail
}));
console.log('LIVE_GAS_STATUS: NOT TESTED (Offline mock runtime only)');
console.log('======================================================');

if (totalFail > 0) {
  process.exit(1);
}
