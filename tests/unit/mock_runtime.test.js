/**
 * tests/unit/mock_runtime.test.js — Unit Tests for Generic Offline Mock Runtime & GAS V8 VM Compatibility
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createSuite } = require('../test_harness');
const { createMockRuntime } = require('../mock/gas_mock_runtime');

const ROOT = path.resolve(__dirname, '../..');

function run() {
  const s = createSuite('Generic Mock Runtime & GAS V8 VM');

  s.test('MCK-01', 'PropertiesService, LockService, Utilities, and Logger work offline', function () {
    const mock = createMockRuntime();
    s.assert(mock.LIVE_COMPATIBILITY_DISCLAIMER.indexOf('does NOT prove live') !== -1);

    const props = mock.PropertiesService.getScriptProperties();
    props.setProperty('RSA_PILOT_SEQ', '42');
    s.assertEqual(props.getProperty('RSA_PILOT_SEQ'), '42');

    const lock = mock.LockService.getScriptLock();
    s.assertEqual(lock.tryLock(5000), true);
    s.assertEqual(lock.hasLock(), true);
    lock.releaseLock();
    s.assertEqual(lock.hasLock(), false);

    const b64 = mock.Utilities.base64Encode('survey-test');
    s.assert(b64.length > 0);
    const digest = mock.Utilities.computeDigest(mock.Utilities.DigestAlgorithm.SHA_256, 'abc');
    s.assertEqual(digest.length, 32);

    mock.Logger.log('Event %s count=%d', 'SYNC', 3);
    s.assert(mock.Logger.getLog().indexOf('Event SYNC count=3') !== -1);
  });

  s.test('MCK-02', 'SpreadsheetApp and FormApp simulate sheets, items, branching, and synthetic responses offline', function () {
    const mock = createMockRuntime();
    const ss = mock.SpreadsheetApp.create('Offline Survey Workbook');
    const raw = ss.insertSheet('RAW');
    raw.appendRow(['RESPONSE_ID', 'CONSENT']);
    raw.appendRow(['R-1', 'Yes']);
    s.assertEqual(raw.getLastRow(), 2);
    s.assertEqual(raw.getRange(2, 1, 1, 2).getValues()[0][1], 'Yes');
    mock.SpreadsheetApp.flush();

    const form = mock.FormApp.create('Offline Synthetic Form', false);
    s.assertEqual(form.isPublished(), false, 'Forms must start unpublished when isPublished=false');
    form.setCollectEmail(false).setRequireLogin(false).setIsQuiz(false);
    const mc = form.addMultipleChoiceItem().setTitle('Consent?').setRequired(true);
    const pb = form.addPageBreakItem().setTitle('Section 2');
    mc.setChoices([
      mc.createChoice('Yes', pb),
      mc.createChoice('No', mock.FormApp.PageNavigationType.SUBMIT)
    ]);
    pb.setGoToPage(mock.FormApp.PageNavigationType.SUBMIT);

    const itemAnswerMap = {};
    itemAnswerMap[mc.getId()] = 'Yes';
    form.submitSyntheticResponse('MOCK-R-1', '2026-12-17T08:00:00Z', itemAnswerMap);
    const resps = form.getResponses();
    s.assertEqual(resps.length, 1);
    s.assertEqual(resps[0].getId(), 'MOCK-R-1');
    s.assertEqual(resps[0].getItemResponses()[0].getResponse(), 'Yes');
  });

  s.test('MCK-03', 'Controlled failure injection (ONCE, BUSY_LOCK, AFTER_N) supports partial failure & recovery testing', function () {
    const mock = createMockRuntime();
    const ss = mock.SpreadsheetApp.create('Fault Test');
    const sh = ss.insertSheet('RAW');

    // Inject a single transient failure on appendRow
    mock.injectFailure('SpreadsheetApp.appendRow', { mode: 'ONCE', errorMessage: 'Simulated transient write crash' });
    s.assertThrows(function () {
      sh.appendRow(['R-1']);
    }, 'Simulated transient write crash');
    // Retry succeeds cleanly (recovery!)
    sh.appendRow(['R-1']);
    s.assertEqual(sh.getLastRow(), 1);

    // Inject busy lock once
    mock.injectFailure('LockService.busy', { mode: 'ONCE' });
    const lock = mock.LockService.getScriptLock();
    s.assertEqual(lock.tryLock(1000), false, 'First lock attempt should report busy');
    s.assertEqual(lock.tryLock(1000), true, 'Second lock attempt should succeed after transient busy state');
  });

  s.test('MCK-04', 'All Core Engine .gs files load cleanly together in a single GAS-V8-style global VM context without collisions', function () {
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

    const gsFiles = [
      'src/core/config/config_engine.gs',
      'src/core/schema/schema_validator.gs',
      'src/core/validation/data_validator.gs',
      'src/core/dedup/dedup_engine.gs',
      'src/core/qc/qc_engine.gs',
      'src/core/stats/stats_engine.gs',
      'src/core/pipeline_orchestrator.gs'
    ];

    for (let i = 0; i < gsFiles.length; i++) {
      const code = fs.readFileSync(path.join(ROOT, gsFiles[i]), 'utf8');
      vm.runInContext(code, ctx, { filename: gsFiles[i] });
    }

    s.assert(typeof ctx.RSAConfig === 'object');
    s.assert(typeof ctx.RSASchemaValidator === 'object');
    s.assert(typeof ctx.RSADataValidator === 'object');
    s.assert(typeof ctx.RSADedupEngine === 'object');
    s.assert(typeof ctx.RSAQualityControl === 'object');
    s.assert(typeof ctx.RSAStatsEngine === 'object');
    s.assert(typeof ctx.RSAPipeline === 'object');
  });

  return s.summary();
}

module.exports = { run: run };
