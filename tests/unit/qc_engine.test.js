/**
 * tests/unit/qc_engine.test.js — Unit Tests for Quality Control Engine
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const RSADataValidator = require('../../src/core/validation/data_validator.gs');
const RSADedupEngine = require('../../src/core/dedup/dedup_engine.gs');
const RSAQualityControl = require('../../src/core/qc/qc_engine.gs');

const ROOT = path.resolve(__dirname, '../..');
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));

function run() {
  const s = createSuite('Quality Control Engine');

  s.test('QC-01', 'Classifies VALID_COMPLETE, VALID_PARTIAL, INELIGIBLE_NO_CONSENT, and INELIGIBLE_SCREENING accurately', function () {
    const responses = [
      {
        responseId: 'Q-COMPLETE', stage: 'MAIN', timestamp: '2026-12-17T08:00:00Z',
        answers: {
          CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '22',
          SAT_SPACE: '4', SAT_CATALOG: '5', SAT_WIFI: '3',
          ROLE: 'Undergraduate', USED_ASSIST: 'No', SUGGESTION: 'Good lighting', CHANNEL: 'Library desk QR code'
        }
      },
      {
        responseId: 'Q-PARTIAL', stage: 'MAIN', timestamp: '2026-12-17T08:05:00Z',
        answers: {
          CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '28',
          SAT_SPACE: '4' // SAT_CATALOG, SAT_WIFI optional skipped
        }
      },
      {
        responseId: 'Q-NOCONSENT', stage: 'MAIN', timestamp: '2026-12-17T08:10:00Z',
        answers: { CONSENT: 'No, I do not agree' }
      },
      {
        responseId: 'Q-UNDER18', stage: 'MAIN', timestamp: '2026-12-17T08:15:00Z',
        answers: { CONSENT: 'Yes, I agree', AGE_GATE: 'No, under 18' }
      }
    ];

    const val = RSADataValidator.validateBatch(EN_SCHEMA, responses, { stage: 'MAIN' });
    const ded = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, responses, { stage: 'MAIN' });
    const qc = RSAQualityControl.evaluateBatch(EN_SCHEMA, val.results, ded.assessments);

    s.assertEqual(qc.results[0].qcStatus, 'VALID_COMPLETE');
    s.assertEqual(qc.results[0].eligibleForAnalysis, true);
    s.assertEqual(qc.results[1].qcStatus, 'VALID_PARTIAL');
    s.assertEqual(qc.results[1].eligibleForAnalysis, true);
    s.assertEqual(qc.results[2].qcStatus, 'INELIGIBLE_NO_CONSENT');
    s.assertEqual(qc.results[2].eligibleForAnalysis, false);
    s.assertEqual(qc.results[3].qcStatus, 'INELIGIBLE_SCREENING');
    s.assertEqual(qc.results[3].eligibleForAnalysis, false);
    s.assertEqual(qc.summary.eligibleForAnalysisCount, 2);
    s.assertEqual(qc.summary.eligibilityRatePercent, 50);
  });

  s.test('QC-02', 'Flags exclusive option conflict and branch orphan as REVIEW_CONFLICT while keeping rawAnswers untouched', function () {
    const responses = [
      {
        responseId: 'Q-EXCL', stage: 'MAIN', timestamp: '2026-12-17T08:00:00Z',
        answers: {
          CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '25',
          USED_ASSIST: 'Yes', ASSIST_TOPICS: ['Finding books', 'None of the above']
        }
      },
      {
        responseId: 'Q-ORPHAN', stage: 'MAIN', timestamp: '2026-12-17T08:05:00Z',
        answers: {
          CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '25',
          USED_ASSIST: 'No', ASSIST_TOPICS: ['Finding books'] // SEC_ASSIST_DETAIL not reached!
        }
      }
    ];

    const val = RSADataValidator.validateBatch(EN_SCHEMA, responses, { stage: 'MAIN' });
    const ded = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, responses, { stage: 'MAIN' });
    const qc = RSAQualityControl.evaluateBatch(EN_SCHEMA, val.results, ded.assessments);

    s.assertEqual(qc.results[0].qcStatus, 'REVIEW_CONFLICT');
    s.assert(qc.results[0].hasExclusiveConflict === true);
    s.assert(qc.results[0].reasonCodes.some(function (r) { return r.code === 'QC_EXCLUSIVE_OPTION_CONFLICT'; }));

    s.assertEqual(qc.results[1].qcStatus, 'REVIEW_CONFLICT');
    s.assert(qc.results[1].hasBranchOrphan === true);
    // Clean view removes orphan; raw view preserves it untouched
    s.assertEqual(qc.results[1].cleanAnswers.ASSIST_TOPICS, null);
    s.assertDeepEqual(qc.results[1].rawAnswers.ASSIST_TOPICS, ['Finding books']);
  });

  s.test('QC-03', 'PILOT responses are classified as PILOT_EXCLUDED and ineligible for MAIN analysis', function () {
    const resp = {
      responseId: 'Q-PILOT', stage: 'PILOT', timestamp: '2026-12-17T08:00:00Z',
      answers: { CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '22' }
    };
    const val = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    const qc = RSAQualityControl.evaluateResponse(EN_SCHEMA, val, null);
    s.assertEqual(qc.qcStatus, 'PILOT_EXCLUDED');
    s.assertEqual(qc.eligibleForAnalysis, false);
  });

  s.test('QC-04', 'Stage contamination is detected when expectedStage is enforced', function () {
    const resp = {
      responseId: 'Q-CONTAM', stage: 'PILOT', timestamp: '2026-12-17T08:00:00Z',
      answers: { CONSENT: 'Yes, I agree', AGE_GATE: 'Yes, 18 or older', AGE_YRS: '22' }
    };
    const val = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    const qc = RSAQualityControl.evaluateResponse(EN_SCHEMA, val, null, { expectedStage: 'MAIN' });
    s.assertEqual(qc.qcStatus, 'STAGE_CONTAMINATION');
    s.assertEqual(qc.eligibleForAnalysis, false);
    s.assert(qc.reasonCodes.some(function (r) { return r.code === 'QC_STAGE_CONTAMINATION'; }));
  });

  return s.summary();
}

module.exports = { run: run };
