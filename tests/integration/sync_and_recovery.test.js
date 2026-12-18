/**
 * tests/integration/sync_and_recovery.test.js — Phase 03A Sync, Crash Recovery, Concurrency, Stage Isolation & E2E Tests
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createSuite } = require('../test_harness');
const { createMockRuntime } = require('../mock/gas_mock_runtime');
const RSASyncEngine = require('../../src/core/sync/sync_engine.gs');
const RSAOrchestrator = require('../../src/core/sync/orchestrator.gs');
const RSAConfig = require('../../src/core/config/config_engine.gs');

const ROOT = path.resolve(__dirname, '../..');
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));
const ID_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/community_service_satisfaction_id.json'), 'utf8'));
const EN_FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/synthetic_campus_responses.json'), 'utf8'));
const ID_FIXTURE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/synthetic_community_responses.json'), 'utf8'));

function submitFixtureResponses(form, fieldCodeToItemId, fixtureResponses) {
  for (let i = 0; i < fixtureResponses.length; i++) {
    const r = fixtureResponses[i];
    const itemMap = {};
    const keys = Object.keys(r.answers || {});
    for (let k = 0; k < keys.length; k++) {
      const itemId = fieldCodeToItemId[keys[k]];
      if (itemId) itemMap[itemId] = r.answers[keys[k]];
    }
    form.submitSyntheticResponse(r.responseId, r.timestamp, itemMap);
  }
}

function run() {
  const s = createSuite('Phase 03A Sync, Crash Recovery, Concurrency & E2E');

  s.test('SYN-01', 'Incremental batch sync ingests in batches, skips exact duplicates, and updates checkpoint only after integrity pass', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', locale: 'en',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService, utilities: mock.Utilities
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, EN_FIXTURE.responses);

    // Batch 1: limit to 2 of 3 responses
    const sync1 = RSASyncEngine.syncFormResponses({
      schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
      stage: 'MAIN', batchSize: 2, scriptProperties: props,
      spreadsheetApp: mock.SpreadsheetApp, utilities: mock.Utilities
    });
    s.assertEqual(sync1.ok, true);
    s.assertEqual(sync1.ingestedCount, 2);
    s.assertEqual(sync1.remainingUnprocessedCount, 1);
    s.assertEqual(sync1.checkpointUpdated, true);
    s.assertEqual(props.getProperty('RSA_MAIN_LAST_SYNC_COUNT'), '2');

    // Batch 2: ingests remaining 1, skips 2 duplicates
    const sync2 = RSASyncEngine.syncFormResponses({
      schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
      stage: 'MAIN', batchSize: 2, scriptProperties: props,
      spreadsheetApp: mock.SpreadsheetApp, utilities: mock.Utilities
    });
    s.assertEqual(sync2.ok, true);
    s.assertEqual(sync2.ingestedCount, 1);
    s.assertEqual(sync2.skippedDuplicateCount, 2);
    s.assertEqual(sync2.integrity.rawCount, 3);
    s.assertEqual(props.getProperty('RSA_MAIN_LAST_SYNC_COUNT'), '3');
  });

  s.test('SYN-02', 'Pre-write validation blocks stage mismatch and unmapped Item IDs before writing any row', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'PILOT', locale: 'en',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService
    });

    // Attempt to sync MAIN into a PILOT spreadsheet -> must reject!
    s.assertThrows(function () {
      RSASyncEngine.syncFormResponses({
        schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
        stage: 'MAIN', itemIdToFieldCode: env.formResult.itemIdToFieldCode,
        itemIdToType: env.formResult.itemIdToType
      });
    }, 'SYNC_STAGE_MISMATCH');

    // Add an extra unmapped item to form -> must reject!
    env.formResult.form.addTextItem().setTitle('Unmapped Rogue Question');
    s.assertThrows(function () {
      RSASyncEngine.syncFormResponses({
        schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
        stage: 'PILOT', scriptProperties: props
      });
    }, 'SYNC_UNMAPPED_ITEM_ID');
  });

  s.test('REC-01', 'Crash between RAW write and REGISTRY write recovers 1:1 with zero duplicate RAW rows or RIDs', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, EN_FIXTURE.responses);

    // Inject failure on REGISTRY appendRow (after RAW row 1 has already been appended!)
    mock.injectFailure('SpreadsheetApp.appendRow.REGISTRY', { mode: 'ONCE', errorMessage: 'Simulated crash before REGISTRY' });

    s.assertThrows(function () {
      RSASyncEngine.syncFormResponses({
        schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
        stage: 'MAIN', scriptProperties: props, spreadsheetApp: mock.SpreadsheetApp
      });
    }, 'Simulated crash before REGISTRY');

    // Verify checkpoint was NOT updated during crashed run!
    s.assertEqual(props.getProperty('RSA_MAIN_LAST_SYNC_AT'), null, 'Checkpoint MUST NOT update on failed run');
    s.assertEqual(env.sheetsResult.spreadsheet.getSheetByName('RAW').getLastRow(), 2); // 1 header + 1 partial row
    s.assertEqual(env.sheetsResult.spreadsheet.getSheetByName('REGISTRY').getLastRow(), 1); // 0 data rows yet!

    // Recovery run reconciles the partial RAW row and completes remaining 2 rows
    const rec = RSASyncEngine.syncFormResponses({
      schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
      stage: 'MAIN', scriptProperties: props, spreadsheetApp: mock.SpreadsheetApp
    });
    s.assertEqual(rec.ok, true);
    s.assertEqual(rec.reconciliation.repairedRegistryCount, 1);
    s.assertEqual(rec.reconciliation.repairedScreenLogCount, 1);
    s.assertEqual(rec.integrity.valid, true);
    s.assertEqual(rec.integrity.rawCount, 3);
    s.assertEqual(rec.integrity.registryCount, 3);
    s.assertEqual(rec.integrity.screenLogCount, 3);
    s.assertEqual(rec.checkpointUpdated, true);
  });

  s.test('REC-02', 'Crash between REGISTRY write and SCREEN_LOG write recovers cleanly on retry', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, [EN_FIXTURE.responses[0]]);

    mock.injectFailure('SpreadsheetApp.appendRow.SCREEN_LOG', { mode: 'ONCE', errorMessage: 'Crash before SCREEN_LOG' });
    s.assertThrows(function () {
      RSASyncEngine.syncFormResponses({
        schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
        stage: 'MAIN', scriptProperties: props
      });
    }, 'Crash before SCREEN_LOG');

    const rec = RSASyncEngine.syncFormResponses({
      schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
      stage: 'MAIN', scriptProperties: props
    });
    s.assertEqual(rec.ok, true);
    s.assertEqual(rec.reconciliation.repairedRegistryCount, 0);
    s.assertEqual(rec.reconciliation.repairedScreenLogCount, 1);
    s.assertEqual(rec.integrity.valid, true);
  });

  s.test('REC-03', 'Crash during checkpoint write recovers via orchestrator bounded retry without duplicate rows', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, EN_FIXTURE.responses);

    mock.injectFailure('PropertiesService.setProperty.RSA_MAIN_LAST_SYNC_AT', { mode: 'ONCE', errorMessage: 'Checkpoint write failed' });

    const out = RSAOrchestrator.runSyncAndQC({
      schema: EN_SCHEMA, stage: 'MAIN', maxRetries: 2,
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService, utilities: mock.Utilities
    });
    s.assertEqual(out.ok, true);
    s.assertEqual(out.syncAttempts, 2, 'Should succeed on 2nd bounded attempt');
    s.assertEqual(out.sync.integrity.rawCount, 3);
  });

  s.test('REC-04', 'QC failure NEVER loses or alters RAW responses and logs sanitized audit entry', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, EN_FIXTURE.responses);

    const out = RSAOrchestrator.runSyncAndQC({
      schema: EN_SCHEMA, stage: 'MAIN',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService,
      onBeforeQC: function () { throw new Error('Simulated QC crash'); }
    });
    s.assertEqual(out.ok, false);
    s.assertEqual(out.qc.rawCountPreserved, 3);
    s.assertEqual(env.sheetsResult.spreadsheet.getSheetByName('RAW').getLastRow(), 4); // 1 header + 3 intact rows
  });

  s.test('CON-01', 'Lock contention prevents concurrent corruption and releases lock cleanly', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    mock.injectFailure('LockService.busy', { mode: 'ONCE' });

    const blocked = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'PILOT',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService
    });
    s.assertEqual(blocked.ok, false);
    s.assertEqual(blocked.code, 'ORCH_LOCK_CONTENTION');

    // Next invocation acquires lock and releases it cleanly in finally
    const ok = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'PILOT',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService
    });
    s.assertEqual(ok.ok, true);
    s.assertEqual(mock.LockService.getScriptLock().hasLock(), false, 'Lock must be released in finally');
  });

  s.test('IDM-01', 'Idempotent orchestrator build reuses existing Form and Spreadsheet without creating duplicate assets', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const first = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'PILOT',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService
    });
    const second = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'PILOT',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService
    });
    s.assertEqual(second.formId, first.formId);
    s.assertEqual(second.spreadsheetId, first.spreadsheetId);
    s.assertEqual(second.reusedForm, true);
    s.assertEqual(second.reusedSpreadsheet, true);
    s.assertEqual(mock.getInvocationCounts()['FormApp.create'], 1);
    s.assertEqual(mock.getInvocationCounts()['SpreadsheetApp.create'], 1);
  });

  s.test('COL-01', 'Identifier collision guard avoids colliding AUTO_RIDs already present in REGISTRY', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService
    });
    // Simulate stale sequence property pointing to 0 while RID-MAIN-0001 is already occupied
    props.setProperty('RSA_MAIN_RID_SEQ', '0');
    const reg = env.sheetsResult.spreadsheet.getSheetByName('REGISTRY');
    const raw = env.sheetsResult.spreadsheet.getSheetByName('RAW');
    const scr = env.sheetsResult.spreadsheet.getSheetByName('SCREEN_LOG');
    raw.appendRow(['PRE-EXISTING-01', 'RID-MAIN-0001', 'SES-MAIN-00000001', 'MAIN', '2026-12-17T07:00:00Z', '2026-12-17T07:00:00Z', '1.0.0']);
    reg.appendRow(['RID-MAIN-0001', 'SES-MAIN-00000001', 'PRE-EXISTING-01', 'MAIN', '2026-12-17T07:00:00Z', 'SYNCED', 'PENDING_QC', 'FALSE']);
    scr.appendRow(['PRE-EXISTING-01', 'RID-MAIN-0001', 'MAIN', '', '', 'PENDING', 'PENDING', '2026-12-17T07:00:00Z']);

    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, [EN_FIXTURE.responses[0]]);
    const sync = RSASyncEngine.syncFormResponses({
      schema: EN_SCHEMA, form: env.formResult.form, spreadsheet: env.sheetsResult.spreadsheet,
      stage: 'MAIN', scriptProperties: props
    });
    s.assertEqual(sync.ok, true);
    s.assertEqual(sync.integrity.valid, true);
    const rawRows = RSASyncEngine.readSheetRowsAsObjects(raw);
    s.assertEqual(rawRows[1].AUTO_RID, 'RID-MAIN-0002', 'Must advance sequence past occupied RID-MAIN-0001');
  });

  s.test('ISO-01', 'PILOT and MAIN environments remain completely isolated with separate assets and namespaces', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const pilot = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'PILOT', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    const main = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    s.assert(pilot.formId !== main.formId, 'PILOT and MAIN must use distinct Forms');
    s.assert(pilot.spreadsheetId !== main.spreadsheetId, 'PILOT and MAIN must use distinct Spreadsheets');

    submitFixtureResponses(pilot.formResult.form, pilot.formResult.fieldCodeToItemId, EN_FIXTURE.responses);
    const pilotRun = RSAOrchestrator.runSyncAndQC({
      schema: EN_SCHEMA, stage: 'PILOT', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });
    s.assertEqual(pilotRun.ok, true);
    s.assertEqual(pilotRun.qc.qcSummary.eligibleForAnalysisCount, 0, 'PILOT responses must be PILOT_EXCLUDED');
    s.assertEqual(main.sheetsResult.spreadsheet.getSheetByName('RAW').getLastRow(), 1, 'MAIN RAW must remain untouched');
  });

  s.test('E2E-03A-EN', 'Full EN Synthetic Survey E2E: Form Build -> Submit -> Sync -> QC -> CLEAN/UNIQUE/MULTI -> Stats', function () {
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', locale: 'en',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService, utilities: mock.Utilities
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, EN_FIXTURE.responses);

    const out = RSAOrchestrator.runSyncAndQC({
      schema: EN_SCHEMA, stage: 'MAIN',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService, utilities: mock.Utilities
    });
    s.assertEqual(out.ok, true);
    s.assertEqual(out.state, 'COMPLETED');
    s.assertEqual(out.qc.qcSummary.totalResponses, 3);
    s.assertEqual(out.qc.qcSummary.eligibleForAnalysisCount, 1);
    s.assertEqual(out.qc.dedupSummary.patternMatchingEnabled, false, 'Pattern matching must be disabled by default');
    s.assertEqual(out.qc.descriptiveStats.numeric.SAT_SPACE.mean, 4);
    s.assertEqual(env.sheetsResult.spreadsheet.getSheetByName('CLEAN').getLastRow(), 4);
    s.assertEqual(env.sheetsResult.spreadsheet.getSheetByName('UNIQUE').getLastRow(), 4);
    s.assert(env.sheetsResult.spreadsheet.getSheetByName('MULTI').getLastRow() > 1);
  });

  s.test('E2E-03A-ID', 'Full ID Synthetic Survey E2E (id_ID semicolon locale): Form Build -> Submit -> Sync -> QC -> Stats', function () {
    const mock = createMockRuntime({ spreadsheetLocale: 'id_ID' });
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: ID_SCHEMA, stage: 'MAIN', locale: 'id',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService, utilities: mock.Utilities
    });
    submitFixtureResponses(env.formResult.form, env.formResult.fieldCodeToItemId, ID_FIXTURE.responses);

    const out = RSAOrchestrator.runSyncAndQC({
      schema: ID_SCHEMA, stage: 'MAIN',
      formApp: mock.FormApp, spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: props, lockService: mock.LockService, utilities: mock.Utilities
    });
    s.assertEqual(out.ok, true);
    s.assertEqual(out.qc.qcSummary.totalResponses, 2);
    s.assertEqual(out.qc.qcSummary.eligibleForAnalysisCount, 1);
    s.assertEqual(out.qc.descriptiveStats.numeric.USIA.mean, 64);
  });

  s.test('SEC-03A-01', 'Sentinel & formula injection payloads never leak into AUDIT_LOG/QC_LOG/REASONS and never execute as formulas', function () {
    const SENTINEL = '=SECRET_RESPONDENT_ANSWER_999';
    const mock = createMockRuntime();
    const props = mock.PropertiesService.getScriptProperties();
    const env = RSAOrchestrator.buildSurveyEnvironment({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });

    const fMap = env.formResult.fieldCodeToItemId;
    const itemAnswers = {};
    itemAnswers[fMap.CONSENT] = 'Yes, I agree';
    itemAnswers[fMap.AGE_GATE] = 'Yes, 18 or older';
    itemAnswers[fMap.AGE_YRS] = SENTINEL;
    itemAnswers[fMap.SUGGESTION] = SENTINEL;
    env.formResult.form.submitSyntheticResponse('SEC-R1', '2026-12-18T01:00:00Z', itemAnswers);

    RSAOrchestrator.runSyncAndQC({
      schema: EN_SCHEMA, stage: 'MAIN', formApp: mock.FormApp,
      spreadsheetApp: mock.SpreadsheetApp, scriptProperties: props, lockService: mock.LockService
    });

    const ss = env.sheetsResult.spreadsheet;
    const auditText = JSON.stringify(ss.getSheetByName('AUDIT_LOG').getDataRange().getValues());
    const qcLogText = JSON.stringify(ss.getSheetByName('QC_LOG').getDataRange().getValues());
    const reasonsText = JSON.stringify(ss.getSheetByName('REASONS').getDataRange().getValues());
    const rawFormulas = JSON.stringify(ss.getSheetByName('RAW').getDataRange().getFormulas());

    s.assert(auditText.indexOf(SENTINEL) === -1, 'Sentinel leaked into AUDIT_LOG');
    s.assert(qcLogText.indexOf(SENTINEL) === -1, 'Sentinel leaked into QC_LOG');
    s.assert(reasonsText.indexOf(SENTINEL) === -1, 'Sentinel leaked into REASONS');
    s.assert(rawFormulas.indexOf('SECRET_RESPONDENT_ANSWER_999') === -1, 'Formula injection was not neutralized in RAW');
  });

  s.test('VM-03A-01', 'All 13 Core Engine & Phase 03A .gs files concatenate cleanly in a single GAS-V8 VM global scope', function () {
    const mock = createMockRuntime();
    const sandbox = {
      Logger: mock.Logger,
      PropertiesService: mock.PropertiesService,
      LockService: mock.LockService,
      SpreadsheetApp: mock.SpreadsheetApp,
      FormApp: mock.FormApp,
      Utilities: mock.Utilities,
      console: console
    };
    sandbox.globalThis = sandbox;
    const ctx = vm.createContext(sandbox);

    const allGsFiles = [
      'src/core/config/config_engine.gs',
      'src/core/schema/schema_validator.gs',
      'src/core/validation/data_validator.gs',
      'src/core/dedup/dedup_engine.gs',
      'src/core/qc/qc_engine.gs',
      'src/core/stats/stats_engine.gs',
      'src/core/pipeline_orchestrator.gs',
      'src/core/forms/forms_builder.gs',
      'src/core/sheets/locale_adapter.gs',
      'src/core/sheets/sheets_builder.gs',
      'src/core/sync/sync_engine.gs',
      'src/core/sync/qc_integration.gs',
      'src/core/sync/orchestrator.gs'
    ];

    for (let i = 0; i < allGsFiles.length; i++) {
      const code = fs.readFileSync(path.join(ROOT, allGsFiles[i]), 'utf8');
      vm.runInContext(code, ctx, { filename: allGsFiles[i] });
    }

    s.assert(typeof ctx.RSAFormsBuilder === 'object');
    s.assert(typeof ctx.RSALocaleAdapter === 'object');
    s.assert(typeof ctx.RSASheetsBuilder === 'object');
    s.assert(typeof ctx.RSASyncEngine === 'object');
    s.assert(typeof ctx.RSAQCIntegration === 'object');
    s.assert(typeof ctx.RSAOrchestrator === 'object');
  });

  return s.summary();
}

module.exports = { run: run };
