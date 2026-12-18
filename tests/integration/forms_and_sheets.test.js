/**
 * tests/integration/forms_and_sheets.test.js — Phase 03A Forms Builder, Sheets Builder, Locale & Formula Injection Tests
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createSuite } = require('../test_harness');
const { createMockRuntime } = require('../mock/gas_mock_runtime');
const RSAFormsBuilder = require('../../src/core/forms/forms_builder.gs');
const RSASheetsBuilder = require('../../src/core/sheets/sheets_builder.gs');
const RSALocaleAdapter = require('../../src/core/sheets/locale_adapter.gs');

const ROOT = path.resolve(__dirname, '../..');
const EN_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));
const ID_SCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/community_service_satisfaction_id.json'), 'utf8'));

function run() {
  const s = createSuite('Phase 03A Forms, Sheets, Locale & Formula Injection');

  s.test('FRM-01', 'Forms Builder enforces secure defaults, metadata, version tracking, and maps all items (EN & ID)', function () {
    const mock = createMockRuntime();
    const res = RSAFormsBuilder.buildForm(EN_SCHEMA, {
      stage: 'PILOT',
      locale: 'en',
      formApp: mock.FormApp,
      scriptProperties: mock.PropertiesService.getScriptProperties()
    });

    const pState = res.form.getPrivacyState();
    s.assertEqual(pState.published, false, 'Form must start unpublished');
    s.assertEqual(pState.acceptingResponses, false, 'Accepting responses must be disabled');
    s.assertEqual(pState.collectEmail, false, 'Email collection must be disabled');
    s.assertEqual(pState.requireLogin, false, 'Require login must be disabled');
    s.assertEqual(pState.isQuiz, false, 'Quiz mode must be disabled');
    s.assertEqual(pState.allowResponseEdits, false, 'Response edits must be disabled');
    s.assertEqual(pState.shuffleQuestions, false, 'Shuffle questions must be disabled');
    s.assertEqual(res.sectionCount, 6);
    s.assertEqual(res.questionCount, 11);
    s.assertEqual(Object.keys(res.itemIdToFieldCode).length, 11);
    s.assertEqual(res.liveVerified, false);
    s.assert(res.form.getTitle().indexOf('[PILOT v1.0.0]') !== -1);

    // Verify ID schema also builds cleanly
    const resId = RSAFormsBuilder.buildForm(ID_SCHEMA, {
      stage: 'PILOT',
      locale: 'id',
      formApp: mock.FormApp
    });
    s.assert(resId.form.getDescription().indexOf('TAHAP PILOT') !== -1);
    s.assertEqual(resId.questionCount, 10);
  });

  s.test('FRM-02', 'Forms Builder wires choice branches and true GAS PageBreakItem.setGoToPage() semantics', function () {
    const mock = createMockRuntime();
    const res = RSAFormsBuilder.buildForm(EN_SCHEMA, {
      stage: 'PILOT',
      formApp: mock.FormApp
    });

    const items = res.form.getItems();
    const consentItem = items.find(function (it) { return String(it.getId()) === res.fieldCodeToItemId.CONSENT; });
    const choices = consentItem.getChoices();
    s.assertEqual(choices.length, 2);
    s.assertEqual(choices[1].getGotoPage(), mock.FormApp.PageNavigationType.SUBMIT, '"No, I do not agree" must jump to SUBMIT');

    // PageBreak for Section 1 (SEC_AGE_GATE) governs default exit of Section 0 (SEC_CONSENT -> SUBMIT)
    const pageBreaks = items.filter(function (it) { return it.getType() === mock.FormApp.ItemType.PAGE_BREAK; });
    s.assertEqual(pageBreaks.length, 5);
    s.assertEqual(pageBreaks[0].getGoToPage(), mock.FormApp.PageNavigationType.SUBMIT, 'SEC_CONSENT defaultNext=SUBMIT');
    s.assertEqual(pageBreaks[1].getGoToPage(), mock.FormApp.PageNavigationType.SUBMIT, 'SEC_AGE_GATE defaultNext=SUBMIT');
  });

  s.test('FRM-03', 'Forms Builder rejects invalid schema before creating any form asset', function () {
    const mock = createMockRuntime();
    const bad = JSON.parse(JSON.stringify(EN_SCHEMA));
    bad.metadata.privacyDefaults.collectEmail = true;
    s.assertThrows(function () {
      RSAFormsBuilder.buildForm(bad, { formApp: mock.FormApp });
    }, 'FORMS_SCHEMA_INVALID');
    s.assertEqual(mock.getInvocationCounts()['FormApp.create'] || 0, 0, 'Must not call FormApp.create on invalid schema');
  });

  s.test('SHT-01', 'Sheets Builder creates all 15 generic tabs, headers, CONFIG, CODEBOOK, and zero formula errors', function () {
    const mock = createMockRuntime();
    const formRes = RSAFormsBuilder.buildForm(EN_SCHEMA, { stage: 'PILOT', formApp: mock.FormApp });
    const ssRes = RSASheetsBuilder.buildSpreadsheet(EN_SCHEMA, {
      stage: 'PILOT',
      locale: 'en',
      spreadsheetApp: mock.SpreadsheetApp,
      scriptProperties: mock.PropertiesService.getScriptProperties(),
      itemMapRows: formRes.itemMapRows,
      utilities: mock.Utilities
    });

    s.assertEqual(ssRes.tabCount, 15);
    s.assertEqual(ssRes.createdTabs.length, 15);
    s.assertEqual(ssRes.formulaErrorScan.clean, true, 'EN spreadsheet formulas must have 0 errors');
    s.assertEqual(ssRes.spreadsheet.getSheetByName('CODEBOOK').getLastRow(), 12); // 1 header + 11 vars
    s.assertEqual(ssRes.spreadsheet.getSheetByName('ITEM_MAP').getLastRow(), 12); // 1 header + 11 items
    s.assertEqual(ssRes.spreadsheet.getSheetByName('RAW').getProtections().length, 1);
  });

  s.test('SHT-02', 'Sheets Builder is idempotent on repeat runs and rejects corrupted or duplicate headers', function () {
    const mock = createMockRuntime();
    const first = RSASheetsBuilder.buildSpreadsheet(EN_SCHEMA, { stage: 'PILOT', spreadsheetApp: mock.SpreadsheetApp });
    const second = RSASheetsBuilder.buildSpreadsheet(EN_SCHEMA, {
      stage: 'PILOT',
      spreadsheetId: first.spreadsheetId,
      spreadsheetApp: mock.SpreadsheetApp
    });
    s.assertEqual(second.createdNewSpreadsheet, false);
    s.assertEqual(second.createdTabs.length, 0);
    s.assertEqual(second.existingTabs.length, 15);

    // Corrupt a header in RAW to create a duplicate header
    const raw = first.spreadsheet.getSheetByName('RAW');
    raw.getRange(1, 2, 1, 1).setValue('FORM_RESPONSE_ID');
    s.assertThrows(function () {
      RSASheetsBuilder.buildSpreadsheet(EN_SCHEMA, {
        stage: 'PILOT',
        spreadsheetId: first.spreadsheetId,
        spreadsheetApp: mock.SpreadsheetApp
      });
    }, 'SHEETS_HEADER_INTEGRITY_ERROR');
  });

  s.test('LOC-01', 'Locale Adapter supports EN (,) and ID (;) formulas and detects #ERROR! on separator mismatch', function () {
    const mock = createMockRuntime({ spreadsheetLocale: 'id_ID' });
    const ssRes = RSASheetsBuilder.buildSpreadsheet(ID_SCHEMA, {
      stage: 'PILOT',
      locale: 'id',
      spreadsheetApp: mock.SpreadsheetApp,
      utilities: mock.Utilities
    });
    s.assertEqual(ssRes.localeProfile.formulaSeparator, ';');
    s.assertEqual(ssRes.formulaErrorScan.clean, true, 'ID semicolon formulas must pass cleanly in id_ID locale');

    // Inject a comma-separated formula into id_ID sheet -> must be detected as #ERROR!
    const mon = ssRes.spreadsheet.getSheetByName('MONITOR');
    mon.appendRow(['BROKEN_FORMULA', '=IF(1=1,"A","B")', 'Wrong separator for id_ID']);
    const scanAfter = RSALocaleAdapter.scanSheetForFormulaErrors(mon);
    s.assertEqual(scanAfter.clean, false);
    s.assertEqual(scanAfter.errors[0].errorToken, '#ERROR!');
    s.assertEqual(RSALocaleAdapter.parseLocaleNumber('3,75', 'id'), 3.75);
    s.assertEqual(RSALocaleAdapter.parseLocaleNumber('3.75', 'en'), 3.75);
  });

  s.test('FINJ-01', 'Formula injection payloads (=, +, -, @, leading space =) are neutralized without altering text meaning', function () {
    const mock = createMockRuntime();
    const ss = mock.SpreadsheetApp.create('Formula Injection Test');
    const sh = ss.insertSheet('RAW');
    const payloads = [
      '=HYPERLINK("http://evil.example","Click")',
      '+CMD|\' /C calc\'!A0',
      '-2+3',
      '@SUM(1,1)',
      '  =1+1'
    ];
    const sanitized = RSASheetsBuilder.sanitizeRowForSheet(payloads);
    sh.appendRow(sanitized);

    const formulas = sh.getRange(1, 1, 1, payloads.length).getFormulas()[0];
    const values = sh.getRange(1, 1, 1, payloads.length).getValues()[0];
    for (let i = 0; i < payloads.length; i++) {
      s.assertEqual(formulas[i], '', 'Payload ' + i + ' must NOT be stored as an executable formula');
      s.assertEqual(values[i], payloads[i], 'Display value must preserve exact respondent text meaning');
    }
  });

  return s.summary();
}

module.exports = { run: run };
