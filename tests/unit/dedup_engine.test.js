/**
 * tests/unit/dedup_engine.test.js — Unit Tests for Duplicate Detection Engine
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const RSADedupEngine = require('../../src/core/dedup/dedup_engine.gs');

const ROOT = path.resolve(__dirname, '../..');
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));

function run() {
  const s = createSuite('Duplicate Detection Engine');

  s.test('DED-01', 'Exact technical responseId deduplication flags repeat IDs without deleting', function () {
    const resps = [
      { responseId: 'RESP-1', stage: 'MAIN', timestamp: '2026-12-17T08:00:00.000Z', answers: { AGE_YRS: '21', ROLE: 'Undergraduate' } },
      { responseId: 'RESP-1', stage: 'MAIN', timestamp: '2026-12-17T08:00:00.000Z', answers: { AGE_YRS: '21', ROLE: 'Undergraduate' } }
    ];
    const out = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, resps, { stage: 'MAIN' });
    s.assertEqual(out.uniqueCount, 1);
    s.assertEqual(out.exactDuplicateCount, 1);
    s.assertEqual(out.autoDeletedCount, 0);
    s.assertEqual(out.assessments[1].status, 'EXACT_DUPLICATE_ID');
    s.assertEqual(out.assessments[1].autoRid, out.assessments[0].autoRid);
  });

  s.test('DED-02', 'Soft-flag detects matching pattern when explicitly opted-in and recommends manual review', function () {
    const sharedAnswers = { AGE_YRS: '21', ROLE: 'Undergraduate', SAT_SPACE: '4', SAT_CATALOG: '5', SAT_WIFI: '3' };
    const resps = [
      { responseId: 'RESP-A', stage: 'MAIN', timestamp: '2026-12-17T08:00:00.000Z', answers: sharedAnswers },
      { responseId: 'RESP-B', stage: 'MAIN', timestamp: '2026-12-17T08:02:00.000Z', answers: sharedAnswers }, // 2 min <= 3 min
      { responseId: 'RESP-C', stage: 'MAIN', timestamp: '2026-12-17T08:15:00.000Z', answers: sharedAnswers }  // 15 min > 3 min
    ];
    const out = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, resps, { stage: 'MAIN', enablePatternMatching: true });
    s.assertEqual(out.patternMatchingEnabled, true);
    s.assertEqual(out.softDuplicateCandidateCount, 1);
    s.assertEqual(out.assessments[0].status, 'UNIQUE');
    s.assertEqual(out.assessments[1].status, 'POSSIBLE_DUPLICATE_REVIEW');
    s.assertEqual(out.assessments[1].softFlag, true);
    s.assertEqual(out.assessments[1].matchedPrimaryResponseId, 'RESP-A');
    s.assertEqual(out.assessments[1].recommendedAction, 'MANUAL_REVIEW_REQUIRED');
    s.assertEqual(out.assessments[1].autoDeleted, false);
    s.assertEqual(out.assessments[2].status, 'UNIQUE');
  });

  s.test('DED-06', 'Pattern matching is DISABLED BY DEFAULT until privacy risk is evaluated', function () {
    const sharedAnswers = { AGE_YRS: '21', ROLE: 'Undergraduate', SAT_SPACE: '4', SAT_CATALOG: '5', SAT_WIFI: '3' };
    const resps = [
      { responseId: 'RESP-A', stage: 'MAIN', timestamp: '2026-12-17T08:00:00.000Z', answers: sharedAnswers },
      { responseId: 'RESP-B', stage: 'MAIN', timestamp: '2026-12-17T08:01:00.000Z', answers: sharedAnswers }
    ];
    const out = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, resps, { stage: 'MAIN' });
    s.assertEqual(out.patternMatchingEnabled, false);
    s.assertEqual(out.softDuplicateCandidateCount, 0);
    s.assertEqual(out.assessments[0].patternHash, null);
    s.assertEqual(out.assessments[1].status, 'UNIQUE');
  });

  s.test('DED-03', 'PILOT and MAIN responses never cross-match in soft duplicate detection and have isolated RID sequences', function () {
    const sharedAnswers = { AGE_YRS: '21', ROLE: 'Undergraduate', SAT_SPACE: '4', SAT_CATALOG: '5', SAT_WIFI: '3' };
    const resps = [
      { responseId: 'P-1', stage: 'PILOT', timestamp: '2026-12-17T08:00:00.000Z', answers: sharedAnswers },
      { responseId: 'M-1', stage: 'MAIN', timestamp: '2026-12-17T08:01:00.000Z', answers: sharedAnswers }
    ];
    const out = RSADedupEngine.analyzeDuplicates(EN_SCHEMA, resps);
    s.assertEqual(out.softDuplicateCandidateCount, 0);
    s.assertEqual(out.assessments[0].autoRid, 'RID-PILOT-0001');
    s.assertEqual(out.assessments[1].autoRid, 'RID-MAIN-0001');
  });

  s.test('DED-04', 'Anonymous pattern contains only hashes, never raw respondent answer values', function () {
    const pattern = RSADedupEngine.computeAnonymousPattern(
      { AGE_YRS: '21', ROLE: 'SECRET_ROLE_SENTINEL_999' },
      ['AGE_YRS', 'ROLE']
    );
    const serialized = JSON.stringify(pattern);
    s.assert(serialized.indexOf('SECRET_ROLE_SENTINEL_999') === -1, 'Anonymous pattern must not contain raw values');
    s.assert(typeof pattern.patternHash === 'string' && pattern.patternHash.length === 8);
  });

  s.test('DED-05', 'Hard guardrail throws SECURITY_POLICY_VIOLATION if autoDeleteSoftDuplicates=true is attempted', function () {
    s.assertThrows(function () {
      RSADedupEngine.analyzeDuplicates(EN_SCHEMA, [], { autoDeleteSoftDuplicates: true });
    }, 'SECURITY_POLICY_VIOLATION');
  });

  return s.summary();
}

module.exports = { run: run };
