/**
 * tests/unit/schema_validator.test.js — Unit Tests for Schema Validation Engine
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const RSASchemaValidator = require('../../src/core/schema/schema_validator.gs');

const ROOT = path.resolve(__dirname, '../..');
const CONTRACT = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/core/schema/survey.schema.v1.json'), 'utf8'));
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));
const ID_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/community_service_satisfaction_id.json'), 'utf8'));

function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

function run() {
  const s = createSuite('Schema Validation Engine');

  s.test('SCH-V01', 'Both EN and ID synthetic schemas pass contract and business rule validation', function () {
    const rEn = RSASchemaValidator.validateSchema(EN_SCHEMA, CONTRACT);
    const rId = RSASchemaValidator.validateSchema(ID_SCHEMA, CONTRACT);
    s.assert(rEn.valid === true, 'EN schema must pass: ' + JSON.stringify(rEn.errors));
    s.assert(rId.valid === true, 'ID schema must pass: ' + JSON.stringify(rId.errors));
    s.assert(rEn.contract.contractValidationScope.standard.indexOf('Subset Only') !== -1, 'Must explicitly state subset scope');
  });

  s.test('SCH-V02', 'Contract layer rejects unexpected top-level additionalProperties', function () {
    const doc = clone(EN_SCHEMA);
    doc.unexpectedExtraField = 'not-allowed';
    const res = RSASchemaValidator.validateSchema(doc, CONTRACT);
    s.assert(res.valid === false);
    s.assert(res.contract.errors.some(function (e) { return e.code === 'CONTRACT_ADDITIONAL_PROPERTY' && e.layer === 'CONTRACT'; }));
  });

  s.test('SCH-V03', 'Business layer detects duplicate fieldCode and duplicate sectionId', function () {
    const doc = clone(EN_SCHEMA);
    doc.sections[2].questions[1].fieldCode = 'AGE_YRS';
    doc.sections[1].sectionId = 'SEC_CONSENT';
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === false);
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_DUPLICATE_FIELD_CODE'; }));
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_DUPLICATE_SECTION_ID'; }));
  });

  s.test('SCH-V04', 'Business layer detects circular branching cycles (direct and multi-hop)', function () {
    const doc = clone(EN_SCHEMA);
    // Create cycle: SEC_ASSIST_DETAIL -> SEC_PROFILE -> SEC_ASSIST_DETAIL
    doc.sections[4].defaultNext = 'SEC_PROFILE';
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === false);
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_CIRCULAR_BRANCHING'; }), 'Must detect circular branching');
  });

  s.test('SCH-V05', 'Business layer rejects native branching on TEXT/CHECKBOX/SCALE items', function () {
    const doc = clone(EN_SCHEMA);
    doc.sections[2].questions[0].branches = { '18': 'SEC_PROFILE' };
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === false);
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_NATIVE_BRANCH_UNSUPPORTED'; }));
  });

  s.test('SCH-V06', 'Business layer validates exclusiveOptions membership and CHECKBOX-only rule', function () {
    const doc = clone(EN_SCHEMA);
    doc.sections[4].questions[0].exclusiveOptions = ['Ghost Option'];
    doc.sections[0].questions[0].exclusiveOptions = ['Yes, I agree']; // MULTIPLE_CHOICE, not CHECKBOX
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === false);
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_EXCLUSIVE_OPTION_MISSING'; }));
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_EXCLUSIVE_NON_CHECKBOX'; }));
  });

  s.test('SCH-V07', 'Business layer validates missingValuePolicy negative integer uniqueness', function () {
    const doc = clone(EN_SCHEMA);
    doc.missingValuePolicy.categories.push({ code: 'NOT_ASKED_BRANCH', numericCode: 5, description: 'Invalid positive & duplicate' });
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === false);
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_MISSING_CODE_DUPLICATE'; }));
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_MISSING_NUMCODE_INVALID'; }));
  });

  s.test('SCH-V08', 'Business layer rejects privacy violations and auto-delete soft duplicates', function () {
    const doc = clone(EN_SCHEMA);
    doc.metadata.privacyDefaults.collectEmail = true;
    doc.metadata.privacyDefaults.startUnpublished = false;
    doc.duplicateDetection.autoDeleteSoftDuplicates = true;
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === false);
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_PRIVACY_VIOLATION'; }));
    s.assert(res.errors.some(function (e) { return e.code === 'BIZ_DEDUP_AUTODELETE_FORBIDDEN'; }));
  });

  s.test('SCH-V09', 'Business layer warns on unreachable section without false-failing valid graph', function () {
    const doc = clone(EN_SCHEMA);
    doc.sections.push({
      sectionId: 'SEC_ORPHAN_ISLAND',
      title: 'Orphan Section',
      defaultNext: 'SUBMIT',
      questions: [{ fieldCode: 'ORPHAN_Q', type: 'TEXT', title: 'Orphan question?', required: false }]
    });
    const res = RSASchemaValidator.validateBusinessRules(doc);
    s.assert(res.valid === true, 'Unreachable section is a warning, not a fatal error');
    s.assert(res.warnings.some(function (w) { return w.code === 'BIZ_UNREACHABLE_SECTION'; }));
  });

  s.test('SCH-V10', 'Rejects corrupted/non-object schema gracefully', function () {
    const res = RSASchemaValidator.validateSchema(null, CONTRACT);
    s.assert(res.valid === false);
    s.assert(res.errors.length > 0);
  });

  return s.summary();
}

module.exports = { run: run };
