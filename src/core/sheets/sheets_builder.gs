/**
 * src/core/sheets/sheets_builder.gs — Schema-Driven 15-Tab Google Sheets Builder (Phase 03A)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js offline mock runtime.
 *
 * Provisions 15 generic tabs idempotently:
 *   1. RAW        2. REGISTRY   3. SCREEN_LOG  4. ITEM_MAP   5. REASONS
 *   6. QC_LOG     7. CLEAN      8. MULTI       9. ROUTES    10. UNIQUE
 *  11. MONITOR   12. REPORT    13. CONFIG     14. AUDIT_LOG 15. CODEBOOK
 *
 * SECURITY NOTES:
 * - Protects spreadsheet cells from CSV/spreadsheet formula injection (=, +, -, @, \t, \r)
 *   using leading single-quote escaping without altering raw respondent answer meaning.
 * - Sheet warning protection (`sheet.protect().setWarningOnly(true)`) is an operational
 *   guardrail ONLY and is NOT a substitute for Google Drive access control lists (ACLs).
 */

var RSASheetsBuilder = (function () {
  'use strict';

  var STANDARD_TABS = Object.freeze([
    'RAW',
    'REGISTRY',
    'SCREEN_LOG',
    'ITEM_MAP',
    'REASONS',
    'QC_LOG',
    'CLEAN',
    'MULTI',
    'ROUTES',
    'UNIQUE',
    'MONITOR',
    'REPORT',
    'CONFIG',
    'AUDIT_LOG',
    'CODEBOOK'
  ]);

  var FORMULA_INJECTION_REGEX = /^[\s]*[=+\-@\t\r]/;

  function resolveDep(globalName, nodePath) {
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName];
    if (typeof require === 'function' && nodePath) return require(nodePath);
    return null;
  }

  /**
   * Neutralizes spreadsheet formula injection without altering the semantic value of raw text.
   * Leading single-quote (`'`) tells Google Sheets to store and display literal text.
   */
  function sanitizeCellForSheet(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    var str = Array.isArray(value) ? value.join(', ') : String(value);
    if (FORMULA_INJECTION_REGEX.test(str)) {
      return "'" + str;
    }
    return str;
  }

  function sanitizeRowForSheet(rowArray) {
    var out = [];
    for (var i = 0; i < rowArray.length; i++) {
      out.push(sanitizeCellForSheet(rowArray[i]));
    }
    return out;
  }

  /**
   * Validates that a header list contains no blank or duplicate column names.
   */
  function assertUniqueHeaders(headers, sheetName) {
    if (!Array.isArray(headers) || headers.length === 0) {
      throw new Error('SHEETS_EMPTY_HEADERS: Header list cannot be empty for ' + sheetName);
    }
    var seen = {};
    for (var i = 0; i < headers.length; i++) {
      var h = String(headers[i] || '').trim();
      if (!h) {
        throw new Error('SHEETS_BLANK_HEADER: Blank header at column ' + (i + 1) + ' in ' + sheetName);
      }
      if (seen[h]) {
        throw new Error('SHEETS_DUPLICATE_HEADER: Duplicate header "' + h + '" in ' + sheetName);
      }
      seen[h] = true;
    }
    return true;
  }

  /**
   * Verifies that an existing sheet's row-1 headers match expectedHeaders exactly.
   */
  function verifySheetHeaders(sheet, expectedHeaders) {
    if (!sheet) {
      return { valid: false, code: 'SHEET_MISSING', message: 'Sheet does not exist.' };
    }
    if (sheet.getLastRow() === 0) {
      return { valid: false, code: 'HEADERS_MISSING', message: 'Sheet has no header row.' };
    }
    var actual = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    if (actual.length !== expectedHeaders.length) {
      return {
        valid: false,
        code: 'HEADER_COUNT_MISMATCH',
        message: 'Expected ' + expectedHeaders.length + ' headers in ' + sheet.getName() + ' but found ' + actual.length + '.'
      };
    }
    var seen = {};
    for (var i = 0; i < actual.length; i++) {
      var col = String(actual[i] || '');
      if (seen[col]) {
        return { valid: false, code: 'DUPLICATE_HEADER_DETECTED', message: 'Duplicate header "' + col + '" in ' + sheet.getName() + '.' };
      }
      seen[col] = true;
      if (col !== expectedHeaders[i]) {
        return {
          valid: false,
          code: 'HEADER_NAME_MISMATCH',
          message: 'Header mismatch at col ' + (i + 1) + ' in ' + sheet.getName() + ' (expected "' + expectedHeaders[i] + '").'
        };
      }
    }
    return { valid: true, code: 'OK', message: 'Headers verified.' };
  }

  function extractFieldCodes(schema) {
    var codes = [];
    var sections = (schema && schema.sections) || [];
    for (var i = 0; i < sections.length; i++) {
      var qs = sections[i].questions || [];
      for (var j = 0; j < qs.length; j++) {
        codes.push(qs[j].fieldCode);
      }
    }
    return codes;
  }

  function buildTabHeaderDefinitions(schema) {
    var fieldCodes = extractFieldCodes(schema);
    return {
      RAW: ['FORM_RESPONSE_ID', 'AUTO_RID', 'AUTO_SESSION_ID', 'STAGE', 'SUBMITTED_AT_UTC', 'INGESTED_AT_UTC', 'INSTRUMENT_VERSION'].concat(fieldCodes),
      REGISTRY: ['AUTO_RID', 'AUTO_SESSION_ID', 'FORM_RESPONSE_ID', 'STAGE', 'SUBMITTED_AT_UTC', 'SYNC_STATUS', 'QC_STATUS', 'ELIGIBLE_FOR_ANALYSIS'],
      SCREEN_LOG: ['FORM_RESPONSE_ID', 'AUTO_RID', 'STAGE', 'REACHED_SECTIONS', 'SKIPPED_SECTIONS', 'CONSENT_OK', 'SCREENING_OK', 'EVALUATED_AT_UTC'],
      ITEM_MAP: ['ITEM_ID', 'FIELD_CODE', 'SECTION_ID', 'ITEM_TYPE', 'ROLE', 'REQUIRED', 'INSTRUMENT_VERSION'],
      REASONS: ['FORM_RESPONSE_ID', 'AUTO_RID', 'STAGE', 'REASON_CODE', 'FIELD_CODE', 'SEVERITY', 'EXPLANATION'],
      QC_LOG: ['FORM_RESPONSE_ID', 'AUTO_RID', 'STAGE', 'QC_STATUS', 'ELIGIBLE_FOR_ANALYSIS', 'IS_COMPLETE', 'HAS_EXCLUSIVE_CONFLICT', 'HAS_BRANCH_ORPHAN', 'REASON_CODES'],
      CLEAN: ['FORM_RESPONSE_ID', 'AUTO_RID', 'STAGE', 'QC_STATUS', 'ELIGIBLE_FOR_ANALYSIS'].concat(fieldCodes),
      MULTI: ['FORM_RESPONSE_ID', 'AUTO_RID', 'STAGE', 'FIELD_CODE', 'OPTION_CODE', 'OPTION_LABEL', 'ENCODED_VALUE', 'IS_MISSING', 'MISSING_CODE'],
      ROUTES: ['FORM_RESPONSE_ID', 'AUTO_RID', 'STAGE', 'REACHED_SECTIONS', 'SKIPPED_SECTIONS', 'ORPHAN_FIELDS'],
      UNIQUE: ['FORM_RESPONSE_ID', 'AUTO_RID', 'AUTO_SESSION_ID', 'STAGE', 'QC_STATUS', 'ELIGIBLE_FOR_ANALYSIS'],
      MONITOR: ['METRIC', 'VALUE', 'NOTES'],
      REPORT: ['SECTION', 'METRIC', 'VALUE', 'NOTES'],
      CONFIG: ['KEY', 'VALUE', 'UPDATED_AT_UTC'],
      AUDIT_LOG: ['TIMESTAMP_UTC', 'EVENT', 'STAGE', 'STATUS', 'COUNT', 'DETAILS_SAFE'],
      CODEBOOK: ['FIELD_CODE', 'SECTION_ID', 'TYPE', 'ROLE', 'REQUIRED', 'MEASUREMENT_LEVEL', 'VALUE_LABELS_JSON', 'MISSING_CODES_JSON']
    };
  }

  function ensureSheetWithHeaders(spreadsheet, tabName, headers, localeProfile) {
    assertUniqueHeaders(headers, tabName);
    var sheet = spreadsheet.getSheetByName(tabName);
    var created = false;
    if (!sheet) {
      sheet = spreadsheet.insertSheet(tabName);
      created = true;
    }

    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      if (typeof sheet.setFrozenRows === 'function') {
        sheet.setFrozenRows(1);
      }
      // Apply ISO timestamp formatting on timestamp columns if present
      for (var c = 0; c < headers.length; c++) {
        if (headers[c].indexOf('_AT_UTC') !== -1 || headers[c] === 'TIMESTAMP_UTC') {
          sheet.getRange(2, c + 1, 1, 1).setNumberFormat(localeProfile.timestampFormat);
        }
      }
    } else {
      var check = verifySheetHeaders(sheet, headers);
      if (!check.valid) {
        throw new Error('SHEETS_HEADER_INTEGRITY_ERROR: ' + check.message);
      }
    }

    return { sheet: sheet, created: created };
  }

  /**
   * Idempotently builds or verifies the 15-tab Research Survey Automation spreadsheet.
   */
  function buildSpreadsheet(schema, options) {
    var opts = options || {};
    var SpreadsheetAppApi = opts.spreadsheetApp || (typeof SpreadsheetApp !== 'undefined' ? SpreadsheetApp : null);
    if (!SpreadsheetAppApi) {
      throw new Error('SHEETS_API_UNAVAILABLE: SpreadsheetApp runtime or mock is required.');
    }

    var ConfigEngine = opts.configEngine || resolveDep('RSAConfig', '../config/config_engine.gs');
    var SchemaValidator = opts.schemaValidator || resolveDep('RSASchemaValidator', '../schema/schema_validator.gs');
    var StatsEngine = opts.statsEngine || resolveDep('RSAStatsEngine', '../stats/stats_engine.gs');
    var LocaleAdapter = opts.localeAdapter || resolveDep('RSALocaleAdapter', './locale_adapter.gs');

    if (SchemaValidator) {
      var valRes = SchemaValidator.validateBusinessRules(schema);
      if (!valRes.valid) {
        var err = new Error('SHEETS_SCHEMA_INVALID: Cannot build spreadsheet due to ' + valRes.errors.length + ' schema error(s).');
        err.schemaErrors = valRes.errors;
        throw err;
      }
    }

    var stage = opts.stage || (schema.stages && schema.stages.defaultStage) || 'PILOT';
    if (ConfigEngine && !ConfigEngine.isValidStage(stage)) {
      throw new Error('SHEETS_INVALID_STAGE: Stage must be PILOT or MAIN.');
    }

    var locale = opts.locale || (schema.metadata && schema.metadata.defaultLocale) || 'en';
    var localeProfile = LocaleAdapter.getLocaleProfile(locale, {
      formulaSeparator: (schema.metadata && schema.metadata.formulaSeparator) || undefined,
      timezone: (schema.metadata && schema.metadata.timezone) || 'UTC'
    });

    var ss = opts.spreadsheet || null;
    var createdNewSpreadsheet = false;
    if (!ss && opts.spreadsheetId) {
      ss = SpreadsheetAppApi.openById(opts.spreadsheetId);
    }
    if (!ss) {
      var title = '[' + stage + ' v' + schema.metadata.instrumentVersion + '] ' + schema.metadata.title + ' — Data';
      ss = SpreadsheetAppApi.create(title);
      createdNewSpreadsheet = true;
    }

    if (typeof ss.setSpreadsheetLocale === 'function') {
      ss.setSpreadsheetLocale(localeProfile.spreadsheetLocale);
    }
    if (typeof ss.setSpreadsheetTimeZone === 'function') {
      ss.setSpreadsheetTimeZone(localeProfile.timezone);
    }

    var headerDefs = buildTabHeaderDefinitions(schema);
    var createdTabs = [];
    var existingTabs = [];

    for (var i = 0; i < STANDARD_TABS.length; i++) {
      var tab = STANDARD_TABS[i];
      var res = ensureSheetWithHeaders(ss, tab, headerDefs[tab], localeProfile);
      if (res.created) createdTabs.push(tab);
      else existingTabs.push(tab);
    }

    // Apply operational warning protection on RAW (explicitly NOT a Drive ACL replacement)
    var rawSheet = ss.getSheetByName('RAW');
    if (rawSheet && typeof rawSheet.protect === 'function') {
      rawSheet.protect().setDescription('Append-only RAW guard (operational warning only; use Drive ACLs for access control)').setWarningOnly(true);
    }

    // Apply data validation on REGISTRY.STAGE column (PILOT / MAIN)
    var regSheet = ss.getSheetByName('REGISTRY');
    if (regSheet && typeof SpreadsheetAppApi.newDataValidation === 'function') {
      var stageRule = SpreadsheetAppApi.newDataValidation().requireValueInList(['PILOT', 'MAIN'], true).setAllowInvalid(false).build();
      regSheet.getRange(2, 4, 1, 1).setDataValidation(stageRule);
    }

    // Populate CONFIG metadata if empty (only header row present)
    var configSheet = ss.getSheetByName('CONFIG');
    var nowUtc = LocaleAdapter.normalizeTimestamp(new Date(), localeProfile.timezone, opts.utilities);
    if (configSheet.getLastRow() === 1) {
      var cfgRows = [
        ['SURVEY_ID', schema.metadata.surveyId, nowUtc],
        ['SCHEMA_VERSION', schema.schemaVersion, nowUtc],
        ['INSTRUMENT_VERSION', schema.metadata.instrumentVersion, nowUtc],
        ['STAGE', stage, nowUtc],
        ['LOCALE', localeProfile.locale, nowUtc],
        ['FORMULA_SEPARATOR', localeProfile.formulaSeparator, nowUtc],
        ['TIMEZONE', localeProfile.timezone, nowUtc],
        ['DRIVE_ACL_NOTICE', 'Sheet protection is NOT a replacement for Google Drive ACLs', nowUtc]
      ];
      configSheet.getRange(2, 1, cfgRows.length, 3).setValues(cfgRows);
    }

    // Populate ITEM_MAP if itemMapRows supplied and tab is empty
    var itemMapSheet = ss.getSheetByName('ITEM_MAP');
    if (Array.isArray(opts.itemMapRows) && opts.itemMapRows.length > 0 && itemMapSheet.getLastRow() === 1) {
      var imRows = opts.itemMapRows.map(function (r) {
        return [r.itemId, r.fieldCode, r.sectionId, r.itemType, r.role, String(r.required), r.instrumentVersion];
      });
      itemMapSheet.getRange(2, 1, imRows.length, 7).setValues(imRows);
    }

    // Populate CODEBOOK automatically if empty
    var codebookSheet = ss.getSheetByName('CODEBOOK');
    if (StatsEngine && codebookSheet.getLastRow() === 1) {
      var cb = StatsEngine.generateCodebook(schema);
      var cbRows = cb.variables.map(function (v) {
        return [
          v.fieldCode,
          v.sectionId,
          v.type,
          v.role,
          String(v.required),
          v.measurementLevel,
          JSON.stringify(v.valueLabels),
          JSON.stringify(v.missingCodes)
        ];
      });
      if (cbRows.length > 0) {
        codebookSheet.getRange(2, 1, cbRows.length, 8).setValues(cbRows);
      }
    }

    // Populate locale-aware MONITOR & REPORT formulas if empty
    var monitorSheet = ss.getSheetByName('MONITOR');
    if (monitorSheet.getLastRow() === 1) {
      var sep = localeProfile.formulaSeparator;
      var monitorRows = [
        ['TOTAL_RAW_ROWS', LocaleAdapter.formatFormula('=COUNTA(RAW!A2:A)', sep), 'Append-only ingested form responses'],
        ['TOTAL_REGISTRY_ROWS', LocaleAdapter.formatFormula('=COUNTA(REGISTRY!A2:A)', sep), 'Registered unique technical responses'],
        ['ELIGIBLE_MAIN_COUNT', LocaleAdapter.formatFormula('=COUNTIFS(REGISTRY!D2:D{SEP}"MAIN"{SEP}REGISTRY!H2:H{SEP}TRUE)', sep), 'Eligible MAIN responses (PILOT excluded)'],
        ['PILOT_EXCLUDED_COUNT', LocaleAdapter.formatFormula('=COUNTIF(REGISTRY!D2:D{SEP}"PILOT")', sep), 'Isolated PILOT stage records']
      ];
      monitorSheet.getRange(2, 1, monitorRows.length, 3).setValues(monitorRows);
    }

    var reportSheet = ss.getSheetByName('REPORT');
    if (reportSheet.getLastRow() === 1) {
      var rSep = localeProfile.formulaSeparator;
      var reportRows = [
        ['INTEGRITY', 'RAW_REGISTRY_PARITY', LocaleAdapter.formatFormula('=IF(COUNTA(RAW!A2:A)=COUNTA(REGISTRY!A2:A){SEP}"OK"{SEP}"MISMATCH")', rSep), '1:1 parity check between RAW and REGISTRY'],
        ['ELIGIBILITY', 'ELIGIBILITY_RATE', LocaleAdapter.formatFormula('=IFERROR(COUNTIF(REGISTRY!H2:H{SEP}TRUE)/COUNTA(REGISTRY!A2:A){SEP}0)', rSep), 'Share of eligible responses']
      ];
      reportSheet.getRange(2, 1, reportRows.length, 4).setValues(reportRows);
    }

    // Remove default blank Sheet1 if all 15 standard tabs exist
    var defaultSheet = ss.getSheetByName('Sheet1');
    if (defaultSheet && ss.getSheets().length > STANDARD_TABS.length) {
      ss.deleteSheet(defaultSheet);
    }

    if (typeof SpreadsheetAppApi.flush === 'function') {
      SpreadsheetAppApi.flush();
    }

    // Post-build formula error scan
    var formulaScan = LocaleAdapter.scanSpreadsheetForFormulaErrors(ss);

    // Persist stage-namespaced spreadsheetId if ScriptProperties provided
    var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
    if (opts.scriptProperties && ConfigEngine) {
      opts.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'SPREADSHEET_ID'), ss.getId());
    }

    return {
      spreadsheetId: ss.getId(),
      spreadsheet: ss,
      stage: stage,
      localeProfile: localeProfile,
      createdNewSpreadsheet: createdNewSpreadsheet,
      tabCount: STANDARD_TABS.length,
      createdTabs: createdTabs,
      existingTabs: existingTabs,
      headerDefinitions: headerDefs,
      formulaErrorScan: formulaScan,
      liveVerified: false
    };
  }

  return {
    STANDARD_TABS: STANDARD_TABS,
    sanitizeCellForSheet: sanitizeCellForSheet,
    sanitizeRowForSheet: sanitizeRowForSheet,
    assertUniqueHeaders: assertUniqueHeaders,
    verifySheetHeaders: verifySheetHeaders,
    buildTabHeaderDefinitions: buildTabHeaderDefinitions,
    buildSpreadsheet: buildSpreadsheet
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSASheetsBuilder;
}
