/**
 * tests/unit/data_validator.test.js — Unit Tests for Data Validation Engine
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const RSADataValidator = require('../../src/core/validation/data_validator.gs');

const ROOT = path.resolve(__dirname, '../..');
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));

function run() {
  const s = createSuite('Data Validation Engine');

  s.test('VAL-01', 'Valid complete response passes and preserves rawAnswers untouched', function () {
    const input = {
      responseId: 'R-001',
      timestamp: '2026-12-17T08:00:00.000Z',
      stage: 'MAIN',
      answers: {
        CONSENT: '  Yes, I agree  ',
        AGE_GATE: 'Yes, 18 or older',
        AGE_YRS: '25',
        SAT_SPACE: '4',
        SAT_CATALOG: '5',
        SAT_WIFI: '3',
        ROLE: 'Undergraduate',
        USED_ASSIST: 'Yes',
        ASSIST_TOPICS: ['Finding books', 'Citation tools'],
        SUGGESTION: 'More quiet desks',
        CHANNEL: 'Library desk QR code'
      }
    };
    const res = RSADataValidator.validateResponse(EN_SCHEMA, input);
    s.assert(res.isValid === true, 'Expected valid response: ' + JSON.stringify(res.issues));
    // Raw value must remain completely unaltered (including surrounding whitespace)
    s.assertEqual(res.rawAnswers.CONSENT, '  Yes, I agree  ');
    s.assertEqual(res.normalizedAnswers.CONSENT, 'Yes, I agree');
    s.assertEqual(res.normalizedAnswers.AGE_YRS, 25);
    s.assertEqual(res.normalizedAnswers.SAT_SPACE, 4);
  });

  s.test('VAL-02', 'Numeric out-of-bounds and non-integer inputs are rejected', function () {
    const resp = {
      responseId: 'R-002',
      answers: {
        CONSENT: 'Yes, I agree',
        AGE_GATE: 'Yes, 18 or older',
        AGE_YRS: '150', // max is 100
        SAT_SPACE: '9', // max is 5
        SAT_CATALOG: 'abc'
      }
    };
    const res = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    s.assert(res.isValid === false);
    const codes = res.issues.map(function (i) { return i.code; });
    s.assert(codes.indexOf('VAL_NUMERIC_ABOVE_MAX') !== -1);
    s.assert(codes.indexOf('VAL_SCALE_OUT_OF_RANGE') !== -1);
    s.assert(codes.indexOf('VAL_SCALE_NOT_INTEGER') !== -1);
  });

  s.test('VAL-03', 'Single-choice and checkbox detect invalid options and exclusive option conflicts', function () {
    const resp = {
      responseId: 'R-003',
      answers: {
        CONSENT: 'Yes, I agree',
        AGE_GATE: 'Yes, 18 or older',
        AGE_YRS: '22',
        ROLE: 'Alien Visitor', // Invalid option (allowOther is not true)
        USED_ASSIST: 'Yes',
        ASSIST_TOPICS: ['Finding books', 'None of the above'] // Exclusive conflict!
      }
    };
    const res = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    s.assert(res.isValid === false);
    s.assert(res.issues.some(function (i) { return i.code === 'VAL_INVALID_OPTION' && i.fieldCode === 'ROLE'; }));
    s.assert(res.issues.some(function (i) { return i.code === 'VAL_EXCLUSIVE_OPTION_CONFLICT' && i.fieldCode === 'ASSIST_TOPICS'; }));
  });

  s.test('VAL-04', 'Conditional branching classifies unreached questions as NOT_ASKED_BRANCH (-98) and flags orphans', function () {
    const resp = {
      responseId: 'R-004',
      answers: {
        CONSENT: 'No, I do not agree',
        AGE_YRS: '30' // Orphan answer on unreached section SEC_CORE!
      }
    };
    const res = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    s.assert(res.isValid === true, 'Orphan is a warning, not a schema-type error');
    s.assertDeepEqual(res.reachedSections, ['SEC_CONSENT']);
    s.assertEqual(res.missingClassifications.AGE_YRS.code, 'NOT_ASKED_BRANCH');
    s.assertEqual(res.missingClassifications.AGE_YRS.numericCode, -98);
    s.assert(res.orphanFields.indexOf('AGE_YRS') !== -1);
    // Raw preserved, normalized cleared
    s.assertEqual(res.rawAnswers.AGE_YRS, '30');
    s.assertEqual(res.normalizedAnswers.AGE_YRS, null);
  });

  s.test('VAL-05', 'Missing answer classification distinguishes optional skip (-99) and refusal (-96)', function () {
    const resp = {
      responseId: 'R-005',
      answers: {
        CONSENT: 'Yes, I agree',
        AGE_GATE: 'Yes, 18 or older',
        AGE_YRS: '24',
        ROLE: 'Prefer not to say'
        // SAT_SPACE left blank intentionally
      }
    };
    const res = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    s.assert(res.isValid === true);
    s.assertEqual(res.missingClassifications.SAT_SPACE.numericCode, -99);
    s.assertEqual(res.missingClassifications.ROLE.numericCode, -96);
  });

  s.test('VAL-06', 'Date validation handles valid ISO dates, leap years, invalid calendar dates, and bounds', function () {
    const dateQ = {
      fieldCode: 'VISIT_DATE',
      type: 'DATE',
      required: true,
      validation: { minDate: '2026-01-01', maxDate: '2026-12-31' }
    };
    const policy = { numeric: { SKIPPED_UNKNOWN_REASON: -99 }, codes: { SKIPPED_UNKNOWN_REASON: 'SKIPPED_UNKNOWN_REASON' } };

    const ok = RSADataValidator.validateQuestionAnswer(dateQ, '2026-06-15', 'SEC_1', policy);
    s.assertEqual(ok.issues.length, 0);
    s.assertEqual(ok.normalizedValue, '2026-06-15');

    const badCal = RSADataValidator.validateQuestionAnswer(dateQ, '2026-02-30', 'SEC_1', policy);
    s.assert(badCal.issues.some(function (i) { return i.code === 'VAL_DATE_INVALID_CALENDAR'; }));

    const badBound = RSADataValidator.validateQuestionAnswer(dateQ, '2025-12-31', 'SEC_1', policy);
    s.assert(badBound.issues.some(function (i) { return i.code === 'VAL_DATE_BELOW_MIN'; }));
  });

  s.test('VAL-07', 'Required missing answer on reached section fails validation', function () {
    const resp = {
      responseId: 'R-007',
      answers: {
        CONSENT: 'Yes, I agree',
        AGE_GATE: 'Yes, 18 or older'
        // AGE_YRS is required in SEC_CORE!
      }
    };
    const res = RSADataValidator.validateResponse(EN_SCHEMA, resp);
    s.assert(res.isValid === false);
    s.assert(res.issues.some(function (i) { return i.code === 'VAL_REQUIRED_MISSING' && i.fieldCode === 'AGE_YRS'; }));
  });

  s.test('VAL-08', 'Empty batch returns zero counts cleanly', function () {
    const batch = RSADataValidator.validateBatch(EN_SCHEMA, []);
    s.assertEqual(batch.total, 0);
    s.assertEqual(batch.validCount, 0);
    s.assertEqual(batch.invalidCount, 0);
  });

  return s.summary();
}

module.exports = { run: run };
