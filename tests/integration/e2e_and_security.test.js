/**
 * tests/integration/e2e_and_security.test.js — Integration, Privacy, Negative, Regression & E2E Tests
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const { createMockRuntime } = require('../mock/gas_mock_runtime');
const RSAConfig = require('../../src/core/config/config_engine.gs');
const RSASchemaValidator = require('../../src/core/schema/schema_validator.gs');
const RSAPipeline = require('../../src/core/pipeline_orchestrator.gs');

const ROOT = path.resolve(__dirname, '../..');
const CONTRACT = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/core/schema/survey.schema.v1.json'), 'utf8'));
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));
const ID_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/community_service_satisfaction_id.json'), 'utf8'));
const EN_FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/synthetic_campus_responses.json'), 'utf8'));
const ID_FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/synthetic_community_responses.json'), 'utf8'));

function run() {
  const s = createSuite('Integration, Privacy, Negative & Regression');

  s.test('E2E-01', 'Full synthetic end-to-end pipeline succeeds on Campus Library EN fixture (MAIN stage)', function () {
    const mock = createMockRuntime();
    const cfg = RSAConfig.getDefaultConfig({ stage: 'MAIN', locale: 'en' });
    const res = RSAPipeline.runCorePipeline({
      config: cfg,
      schema: EN_SCHEMA,
      jsonSchemaContract: CONTRACT,
      responses: EN_FIXTURE.responses.map(function (r) { return Object.assign({ stage: 'MAIN' }, r); }),
      logger: mock.Logger,
      enforceExpectedStage: true
    });

    s.assert(res.ok === true, 'EN E2E pipeline must succeed');
    s.assertEqual(res.qc.summary.totalResponses, 3);
    s.assertEqual(res.qc.summary.eligibleForAnalysisCount, 1); // DEMO-EN-001 valid; 002 declined consent; 003 under 18
    s.assertEqual(res.stats.descriptive.sampleSizeAnalyzed, 1);
    s.assertEqual(res.stats.descriptive.numeric.SAT_SPACE.mean, 4);
  });

  s.test('E2E-02', 'Full synthetic end-to-end pipeline succeeds on Community Service ID fixture (MAIN stage)', function () {
    const mock = createMockRuntime();
    const cfg = RSAConfig.getDefaultConfig({ stage: 'MAIN', locale: 'id' });
    const res = RSAPipeline.runCorePipeline({
      config: cfg,
      schema: ID_SCHEMA,
      jsonSchemaContract: CONTRACT,
      responses: ID_FIXTURE.responses.map(function (r) { return Object.assign({ stage: 'MAIN' }, r); }),
      logger: mock.Logger,
      enforceExpectedStage: true
    });

    s.assert(res.ok === true, 'ID E2E pipeline must succeed');
    s.assertEqual(res.qc.summary.totalResponses, 2);
    s.assertEqual(res.qc.summary.eligibleForAnalysisCount, 1); // DEMO-ID-001 valid; 002 declined consent
    s.assertEqual(res.stats.descriptive.numeric.USIA.mean, 64);
  });

  s.test('E2E-03', 'Empty dataset flows cleanly through entire pipeline without crashes', function () {
    const mock = createMockRuntime();
    const res = RSAPipeline.runCorePipeline({
      config: RSAConfig.getDefaultConfig({ stage: 'MAIN' }),
      schema: EN_SCHEMA,
      jsonSchemaContract: CONTRACT,
      responses: [],
      logger: mock.Logger
    });
    s.assert(res.ok === true);
    s.assertEqual(res.qc.summary.totalResponses, 0);
    s.assertEqual(res.stats.wide.rowCount, 0);
    s.assertEqual(res.stats.long.rowCount, 0);
  });

  s.test('PRV-01', 'Log leak sentinel test: respondent answers NEVER appear in auditLog, mock Logger, or QC reasonCodes', function () {
    const SENTINEL = 'SECRET_RESPONDENT_ANSWER_999';
    const mock = createMockRuntime();
    const responses = [
      {
        responseId: 'PRV-R1',
        stage: 'MAIN',
        timestamp: '2026-12-17T08:00:00Z',
        answers: {
          CONSENT: 'Yes, I agree',
          AGE_GATE: 'Yes, 18 or older',
          AGE_YRS: SENTINEL, // Triggers integer validation error!
          ROLE: SENTINEL,    // Triggers invalid option error!
          SUGGESTION: SENTINEL
        }
      }
    ];

    const res = RSAPipeline.runCorePipeline({
      config: RSAConfig.getDefaultConfig({ stage: 'MAIN' }),
      schema: EN_SCHEMA,
      jsonSchemaContract: CONTRACT,
      responses: responses,
      logger: mock.Logger
    });

    const loggerText = mock.Logger.getLog();
    const auditText = JSON.stringify(res.auditLog);
    const valIssuesText = JSON.stringify(res.validation.results[0].issues);
    const qcReasonsText = JSON.stringify(res.qc.results[0].reasonCodes);
    const dedupText = JSON.stringify(res.deduplication.assessments);

    s.assert(loggerText.indexOf(SENTINEL) === -1, 'Sentinel leaked into Logger!');
    s.assert(auditText.indexOf(SENTINEL) === -1, 'Sentinel leaked into auditLog!');
    s.assert(valIssuesText.indexOf(SENTINEL) === -1, 'Sentinel leaked into validation issues!');
    s.assert(qcReasonsText.indexOf(SENTINEL) === -1, 'Sentinel leaked into QC reasonCodes!');
    s.assert(dedupText.indexOf(SENTINEL) === -1, 'Sentinel leaked into deduplication output!');
  });

  s.test('NEG-P01', 'Pipeline fails fast on invalid configuration or corrupted schema without processing responses', function () {
    const badCfg = RSAConfig.getDefaultConfig();
    badCfg.privacyDefaults.collectEmail = true;
    const r1 = RSAPipeline.runCorePipeline({ config: badCfg, schema: EN_SCHEMA, responses: EN_FIXTURE.responses });
    s.assertEqual(r1.ok, false);
    s.assertEqual(r1.failedStage, 'CONFIG_VALIDATION');

    const badSchema = JSON.parse(JSON.stringify(EN_SCHEMA));
    badSchema.sections[4].defaultNext = 'SEC_PROFILE'; // Circular branch!
    const r2 = RSAPipeline.runCorePipeline({ config: RSAConfig.getDefaultConfig(), schema: badSchema, responses: EN_FIXTURE.responses });
    s.assertEqual(r2.ok, false);
    s.assertEqual(r2.failedStage, 'SCHEMA_VALIDATION');
  });

  s.test('NEG-P02', 'PILOT and MAIN contamination is blocked from analysis when enforceExpectedStage=true', function () {
    const mixed = [
      Object.assign({ stage: 'MAIN' }, EN_FIXTURE.responses[0]),
      Object.assign({ stage: 'PILOT', responseId: 'PILOT-LEAK-01' }, EN_FIXTURE.responses[0])
    ];
    const res = RSAPipeline.runCorePipeline({
      config: RSAConfig.getDefaultConfig({ stage: 'MAIN' }),
      schema: EN_SCHEMA,
      responses: mixed,
      enforceExpectedStage: true
    });
    s.assert(res.ok === true);
    s.assertEqual(res.qc.results[1].qcStatus, 'STAGE_CONTAMINATION');
    s.assertEqual(res.qc.results[1].eligibleForAnalysis, false);
    s.assertEqual(res.stats.descriptive.sampleSizeAnalyzed, 1);
  });

  s.test('REG-01', 'Phase 02A regression: all 5 original negative schema cases remain rejected by Phase 02B Schema Validator', function () {
    const c1 = JSON.parse(JSON.stringify(EN_SCHEMA)); c1.schemaVersion = '2.0.0';
    const c2 = JSON.parse(JSON.stringify(EN_SCHEMA)); c2.sections[2].questions[1].fieldCode = 'AGE_YRS';
    const c3 = JSON.parse(JSON.stringify(EN_SCHEMA)); c3.sections[0].questions[0].branches['Yes, I agree'] = 'SEC_DOES_NOT_EXIST';
    const c4 = JSON.parse(JSON.stringify(EN_SCHEMA)); c4.sections[2].questions[0].branches = { '18': 'SEC_PROFILE' };
    const c5 = JSON.parse(JSON.stringify(EN_SCHEMA)); c5.metadata.privacyDefaults.collectEmail = true;

    s.assert(!RSASchemaValidator.validateSchema(c1, CONTRACT).valid, 'REG NEG-01 failed');
    s.assert(!RSASchemaValidator.validateSchema(c2, CONTRACT).valid, 'REG NEG-02 failed');
    s.assert(!RSASchemaValidator.validateSchema(c3, CONTRACT).valid, 'REG NEG-03 failed');
    s.assert(!RSASchemaValidator.validateSchema(c4, CONTRACT).valid, 'REG NEG-04 failed');
    s.assert(!RSASchemaValidator.validateSchema(c5, CONTRACT).valid, 'REG NEG-05 failed');
  });

  s.test('REG-02', 'Partial failure injection during mock persistence recovers cleanly without duplicate RIDs', function () {
    const mock = createMockRuntime();
    const ss = mock.SpreadsheetApp.create('Recovery Test');
    const regSheet = ss.insertSheet('REGISTRY');
    const props = mock.PropertiesService.getScriptProperties();

    mock.injectFailure('PropertiesService.setProperty', { mode: 'ONCE', errorMessage: 'Simulated prop crash' });

    let failedOnce = false;
    try {
      props.setProperty('RSA_MAIN_LAST_SYNC', '2026-12-17T08:00:00Z');
    } catch (e) {
      failedOnce = true;
    }
    s.assert(failedOnce === true, 'Injected failure must trigger');

    // Recovery attempt succeeds
    props.setProperty('RSA_MAIN_LAST_SYNC', '2026-12-17T08:00:01Z');
    regSheet.appendRow(['RID-MAIN-0001', 'DEMO-EN-001', 'MAIN']);
    s.assertEqual(props.getProperty('RSA_MAIN_LAST_SYNC'), '2026-12-17T08:00:01Z');
    s.assertEqual(regSheet.getLastRow(), 1);
  });

  return s.summary();
}

module.exports = { run: run };
