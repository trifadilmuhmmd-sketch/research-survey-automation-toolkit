/**
 * tests/integration/mvp_bundle.test.js — Fast-Track MVP v0.1.0 GAS Package Smoke & Manifest Tests
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createSuite } = require('../test_harness');
const { createMockRuntime } = require('../mock/gas_mock_runtime');

const ROOT = path.resolve(__dirname, '../..');
const PKG_DIR = path.join(ROOT, 'gas_package');

function loadGasPackageInVm(mock) {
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

  const files = ['01_rsa_core_bundle.gs', '02_gas_entrypoint.gs', '03_live_pilot_test_data.gs', '04_live_pilot_runner.gs'];
  for (let i = 0; i < files.length; i++) {
    const code = fs.readFileSync(path.join(PKG_DIR, files[i]), 'utf8');
    vm.runInContext(code, ctx, { filename: files[i] });
  }
  return ctx;
}

function run() {
  const s = createSuite('MVP v0.1.0 GAS Sandbox Package');

  s.test('MVP-01', 'appsscript.json enforces V8 runtime and minimal OAuth scopes (no Drive/Gmail/external)', function () {
    const manifest = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'appsscript.json'), 'utf8'));
    s.assertEqual(manifest.runtimeVersion, 'V8');
    s.assert(Array.isArray(manifest.oauthScopes) && manifest.oauthScopes.length === 3);
    s.assert(manifest.oauthScopes.indexOf('https://www.googleapis.com/auth/forms') !== -1);
    s.assert(manifest.oauthScopes.indexOf('https://www.googleapis.com/auth/spreadsheets') !== -1);
    s.assert(manifest.oauthScopes.indexOf('https://www.googleapis.com/auth/script.scriptapp') !== -1);
    const joined = manifest.oauthScopes.join(' ');
    s.assert(joined.indexOf('drive') === -1, 'Must not request broad Drive scope');
    s.assert(joined.indexOf('gmail') === -1, 'Must not request Gmail scope');
    s.assert(joined.indexOf('external_request') === -1, 'Must not request external_request scope');
  });

  s.test('MVP-02', 'Bundled GAS package executes setup -> synthetic submissions -> sync -> QC -> audit cleanly (EN)', function () {
    const mock = createMockRuntime();
    const ctx = loadGasPackageInVm(mock);

    const setupRes = ctx.setupPilotSurvey('en');
    s.assertEqual(setupRes.ok, true);
    s.assertEqual(setupRes.stage, 'PILOT');
    s.assertEqual(setupRes.formulaErrors, 0);

    // Submit all 5 synthetic live pilot EN cases into the mock Form
    const form = mock.FormApp.openById(setupRes.formId);
    const props = mock.PropertiesService.getScriptProperties();
    const itemIdToField = JSON.parse(props.getProperty('RSA_PILOT_ITEM_ID_MAP'));
    const fieldToItemId = {};
    Object.keys(itemIdToField).forEach(function (id) { fieldToItemId[itemIdToField[id]] = id; });

    const cases = ctx.getSyntheticLiveTestCases('en').cases;
    for (let i = 0; i < cases.length; i++) {
      const ans = cases[i].answers;
      const itemMap = {};
      Object.keys(ans).forEach(function (fc) {
        if (fieldToItemId[fc]) itemMap[fieldToItemId[fc]] = ans[fc];
      });
      form.submitSyntheticResponse(cases[i].caseId, '2026-12-18T06:0' + i + ':00Z', itemMap);
    }

    const syncRes = ctx.syncPilotResponses(200, 'en');
    s.assertEqual(syncRes.ok, true);
    s.assertEqual(syncRes.ingestedCount, 5);

    const qcRes = ctx.runPilotQC('en');
    s.assertEqual(qcRes.ok, true);
    s.assertEqual(qcRes.rawCountPreserved, 5);
    s.assertEqual(qcRes.dedupSummary.patternMatchingEnabled, false);

    const auditRes = ctx.runPilotAudit('en');
    s.assertEqual(auditRes.ok, true);
    s.assertEqual(auditRes.integrity.valid, true);
    s.assertEqual(auditRes.formulaErrorScan.clean, true);
    s.assertEqual(auditRes.privacyChecks.collectsEmail, false);
    s.assertEqual(auditRes.privacyChecks.acceptingResponses, false);

    // Verify formula injection case (=1+1) was neutralized and never leaked into Logger
    const ss = mock.SpreadsheetApp.openById(setupRes.spreadsheetId);
    const rawFormulas = JSON.stringify(ss.getSheetByName('RAW').getDataRange().getFormulas());
    s.assert(rawFormulas.indexOf('=1+1') === -1, 'Formula injection payload must not be stored as formula');
    s.assert(mock.Logger.getLog().indexOf('Extend evening study hours') === -1, 'Raw answer must never appear in Logger');
  });

  s.test('MVP-03', 'Bundled GAS package executes combined syncAndQCPilot + runPilotAudit cleanly (ID semicolon locale)', function () {
    const mock = createMockRuntime({ spreadsheetLocale: 'id_ID' });
    const ctx = loadGasPackageInVm(mock);

    const setupRes = ctx.setupPilotSurvey('id');
    s.assertEqual(setupRes.ok, true);
    s.assertEqual(setupRes.formulaErrors, 0);

    const combined = ctx.syncAndQCPilot(200, 'id');
    s.assertEqual(combined.ok, true);
    const audit = ctx.runPilotAudit('id');
    s.assertEqual(audit.ok, true);
    s.assertEqual(audit.formulaErrorScan.clean, true);
  });

  s.test('MVP-04', '04_live_pilot_runner stops safely on unpublished/closed PILOT Form without opening public access', function () {
    const mock = createMockRuntime();
    const ctx = loadGasPackageInVm(mock);
    const setupRes = ctx.setupPilotSurvey('en');

    const res = ctx.runLivePilotEN();
    s.assertEqual(res.ok, false);
    s.assertEqual(res.blocked, true);
    s.assertEqual(res.blockedReason, 'FORM_UNPUBLISHED+FORM_NOT_ACCEPTING_RESPONSES');
    s.assertEqual(res.publicAccessChanged, false);
    s.assertEqual(res.formStatus.isPublished, false);
    s.assertEqual(res.formStatus.isAcceptingResponses, false);

    // Confirm runner did NOT mutate Form publication or acceptance settings
    const form = mock.FormApp.openById(setupRes.formId);
    s.assertEqual(form.isPublished(), false);
    s.assertEqual(form.isAcceptingResponses(), false);
  });

  s.test('MVP-05', '04_live_pilot_runner stops immediately and reports cause if FormResponse.submit() is blocked by API', function () {
    const mock = createMockRuntime();
    const ctx = loadGasPackageInVm(mock);
    const setupRes = ctx.setupPilotSurvey('en');
    const form = mock.FormApp.openById(setupRes.formId);
    // Simulate form open in sandbox, but API blocks programmatic submit
    form.setPublished(true).setAcceptingResponses(true);
    mock.injectFailure('FormApp.FormResponse.submit', { mode: 'ONCE', errorMessage: 'API rejected programmatic submit' });

    const res = ctx.runLivePilotEN();
    s.assertEqual(res.ok, false);
    s.assertEqual(res.blocked, true);
    s.assertEqual(res.blockedReason, 'FORM_SUBMIT_REJECTED');
    s.assertEqual(res.publicAccessChanged, false);
    s.assert(res.errorMessage.indexOf('API rejected programmatic submit') !== -1);
  });

  s.test('MVP-06', '04_live_pilot_runner runs full EN synthetic submit -> sync -> dedup re-sync -> QC -> integrity audit', function () {
    const mock = createMockRuntime();
    const ctx = loadGasPackageInVm(mock);
    const setupRes = ctx.setupPilotSurvey('en');
    const form = mock.FormApp.openById(setupRes.formId);
    // Simulate sandbox form accepting synthetic test submissions
    form.setPublished(true).setAcceptingResponses(true);

    const res = ctx.runLivePilotEN();
    s.assertEqual(res.ok, true);
    s.assertEqual(res.blocked, false);
    s.assertEqual(res.publicAccessChanged, false);
    s.assertEqual(res.submittedCaseCount, 5);
    s.assertEqual(res.sync1.ingestedCount, 5);
    s.assertEqual(res.deduplicationCheck.verified, true);
    s.assertEqual(res.deduplicationCheck.secondSyncIngested, 0);
    s.assertEqual(res.deduplicationCheck.secondSyncSkippedDuplicates, 5);
    s.assertEqual(res.deduplicationCheck.rawCountStable, true);
    s.assertEqual(res.dedupPatternMatchingEnabled, false);
    s.assertEqual(res.formulaInjectionNeutralized, true);
    s.assertEqual(res.audit.ok, true);
    s.assert(mock.Logger.getLog().indexOf('Extend evening study hours') === -1, 'No raw answer in Logger');
  });

  s.test('MVP-07', '04_live_pilot_runner refuses non-PILOT spreadsheet (stage safety block)', function () {
    const mock = createMockRuntime();
    const ctx = loadGasPackageInVm(mock);
    const setupRes = ctx.setupPilotSurvey('en');
    const ss = mock.SpreadsheetApp.openById(setupRes.spreadsheetId);
    // Tamper CONFIG.STAGE to MAIN -> runner must refuse!
    const cfg = ss.getSheetByName('CONFIG');
    cfg.getRange(5, 2, 1, 1).setValue('MAIN');

    const res = ctx.runLivePilotEN();
    s.assertEqual(res.ok, false);
    s.assertEqual(res.blocked, true);
    s.assertEqual(res.blockedReason, 'NON_PILOT_SPREADSHEET_REJECTED');
  });

  return s.summary();
}

module.exports = { run: run };
