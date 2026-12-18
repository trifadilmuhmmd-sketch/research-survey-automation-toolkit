/**
 * tests/unit/stats_engine.test.js — Unit Tests for Statistical Preparation Foundation
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const RSADataValidator = require('../../src/core/validation/data_validator.gs');
const RSADedupEngine = require('../../src/core/dedup/dedup_engine.gs');
const RSAQualityControl = require('../../src/core/qc/qc_engine.gs');
const RSAStatsEngine = require('../../src/core/stats/stats_engine.gs');

const ROOT = path.resolve(__dirname, '../..');
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));

function run() {
  const s = createSuite('Statistical Preparation Foundation');

  s.test('STA-01', 'Automatic codebook generation captures all variables, value labels, and negative missing codes', function () {
    const cb = RSAStatsEngine.generateCodebook(EN_SCHEMA);
    s.assertEqual(cb.surveyId, 'CAMPUS_LIB_DEMO');
    s.assertEqual(cb.variableCount, 11);
    const roleVar = cb.variables.find(function (v) { return v.fieldCode === 'ROLE'; });
    s.assertEqual(roleVar.valueLabels['1'], 'Undergraduate');
    s.assert(cb.missingValuePolicy.every(function (m) { return m.numericCode <= -1; }));
  });

  s.test('STA-02', 'Descriptive statistics STRICTLY exclude missing codes (-99, -98, -96) from mean/min/max/sd', function () {
    const responses = [
      {
        responseId: 'S-1', stage: 'MAIN', timestamp: '2026-12-17T08:00:00Z',
        answers: { CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '20', SAT_SPACE: '2', ROLE: 'Undergraduate' }
      },
      {
        responseId: 'S-2', stage: 'MAIN', timestamp: '2026-12-17T08:05:00Z',
        answers: { CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '30', SAT_SPACE: '4', ROLE: 'Graduate' }
      },
      {
        responseId: 'S-3', stage: 'MAIN', timestamp: '2026-12-17T08:10:00Z',
        answers: { CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '40', ROLE: 'Prefer not to say' }
        // SAT_SPACE intentionally omitted -> encoded as -99!
      }
    ];

    const val = RSADataValidator.validateBatch(EN_SCHEMA, responses, { stage: 'MAIN' });
    const ded = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, responses, { stage: 'MAIN' });
    const qc = RSAQualityControl.evaluateBatch(EN_SCHEMA, val.results, ded.assessments);

    const stats = RSAStatsEngine.computeDescriptiveStats(EN_SCHEMA, qc.results, { eligibleOnly: true });
    const satSpace = stats.numeric.SAT_SPACE;
    s.assertEqual(satSpace.nTotal, 3);
    s.assertEqual(satSpace.nValid, 2);
    s.assertEqual(satSpace.nMissing, 1);
    // If -99 had leaked into mean, mean would be (2 + 4 - 99)/3 = -31! Must be exactly 3!
    s.assertEqual(satSpace.mean, 3);
    s.assertEqual(satSpace.min, 2);
    s.assertEqual(satSpace.max, 4);
    s.assertEqual(satSpace.median, 3);

    // Categorical ROLE: S-3 is 'Prefer not to say' (-96 missing), so valid N = 2 (50% each)
    const roleStat = stats.categorical.ROLE;
    s.assertEqual(roleStat.nValid, 2);
    s.assertEqual(roleStat.nMissing, 1);
    s.assertEqual(roleStat.frequencies.Undergraduate.validPercent, 50);
  });

  s.test('STA-03', 'Wide-format and long-format transformations encode numeric, categorical, binary checkboxes, and missing codes', function () {
    const responses = [
      {
        responseId: 'W-1', stage: 'MAIN', timestamp: '2026-12-17T08:00:00Z',
        answers: {
          CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '21',
          SAT_SPACE: '5', ROLE: 'Undergraduate', USED_ASSIST: 'Yes',
          ASSIST_TOPICS: ['Finding books', 'Database access']
        }
      }
    ];
    const val = RSADataValidator.validateBatch(EN_SCHEMA, responses, { stage: 'MAIN' });
    const ded = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, responses, { stage: 'MAIN' });
    const qc = RSAQualityControl.evaluateBatch(EN_SCHEMA, val.results, ded.assessments);

    const wide = RSAStatsEngine.toWideFormat(EN_SCHEMA, qc.results, { eligibleOnly: true });
    s.assertEqual(wide.rowCount, 1);
    s.assertEqual(wide.rows[0].AGE_YRS, 21);
    s.assertEqual(wide.rows[0].SAT_SPACE, 5);
    s.assertEqual(wide.rows[0].SAT_CATALOG, -99); // skipped optional
    s.assertEqual(wide.rows[0].ROLE, 1); // Undergraduate is option 1
    s.assertEqual(wide.rows[0].ASSIST_TOPICS__OPT_1, 1); // Finding books
    s.assertEqual(wide.rows[0].ASSIST_TOPICS__OPT_2, 0); // Citation tools
    s.assertEqual(wide.rows[0].ASSIST_TOPICS__OPT_3, 1); // Database access

    const longFmt = RSAStatsEngine.toLongFormat(EN_SCHEMA, qc.results, { eligibleOnly: true });
    s.assert(longFmt.rowCount > 10, 'Long format should emit tidy observation rows');
    const missingRow = longFmt.rows.find(function (r) { return r.fieldCode === 'SAT_CATALOG'; });
    s.assertEqual(missingRow.isMissing, true);
    s.assertEqual(missingRow.encodedValue, -99);
  });

  s.test('STA-04', 'Empty dataset produces safe null descriptive statistics without NaN or division by zero', function () {
    const stats = RSAStatsEngine.computeDescriptiveStats(EN_SCHEMA, []);
    s.assertEqual(stats.sampleSizeAnalyzed, 0);
    s.assertEqual(stats.numeric.SAT_SPACE.nValid, 0);
    s.assertEqual(stats.numeric.SAT_SPACE.mean, null);
    s.assertEqual(stats.numeric.SAT_SPACE.sd, null);
  });

  return s.summary();
}

module.exports = { run: run };
