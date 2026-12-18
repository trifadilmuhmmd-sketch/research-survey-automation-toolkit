/**
 * src/core/sheets/locale_adapter.gs — Locale, Timezone & Formula Adapter (Phase 03A)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js offline mock runtime.
 *
 * Responsibilities:
 * - English (en) & Indonesian (id) locale profiles (generic, zero institution locks)
 * - Comma (,) and semicolon (;) formula separator adaptation
 * - Configurable timezone & ISO timestamp normalization
 * - Date and number format strings per locale
 * - Formula error detection across spreadsheet grids (#ERROR!, #REF!, #NAME?, #VALUE!, #N/A, #DIV/0!, #NUM!)
 */

var RSALocaleAdapter = (function () {
  'use strict';

  var FORMULA_ERRORS = Object.freeze([
    '#ERROR!',
    '#REF!',
    '#NAME?',
    '#VALUE!',
    '#N/A',
    '#DIV/0!',
    '#NUM!'
  ]);

  var LOCALE_PROFILES = Object.freeze({
    en: Object.freeze({
      locale: 'en',
      spreadsheetLocale: 'en_US',
      formulaSeparator: ',',
      decimalSeparator: '.',
      dateFormat: 'yyyy-mm-dd',
      timestampFormat: 'yyyy-mm-dd hh:mm:ss',
      integerFormat: '0',
      decimalFormat: '0.00',
      percentFormat: '0.0%'
    }),
    id: Object.freeze({
      locale: 'id',
      spreadsheetLocale: 'id_ID',
      formulaSeparator: ';',
      decimalSeparator: ',',
      dateFormat: 'yyyy-mm-dd',
      timestampFormat: 'yyyy-mm-dd hh:mm:ss',
      integerFormat: '0',
      decimalFormat: '0.00',
      percentFormat: '0.0%'
    })
  });

  function getLocaleProfile(locale, overrides) {
    var base = LOCALE_PROFILES[locale] || LOCALE_PROFILES.en;
    var out = {
      locale: base.locale,
      spreadsheetLocale: base.spreadsheetLocale,
      formulaSeparator: base.formulaSeparator,
      decimalSeparator: base.decimalSeparator,
      dateFormat: base.dateFormat,
      timestampFormat: base.timestampFormat,
      integerFormat: base.integerFormat,
      decimalFormat: base.decimalFormat,
      percentFormat: base.percentFormat,
      timezone: 'UTC'
    };
    if (overrides && typeof overrides === 'object') {
      if (overrides.formulaSeparator === ',' || overrides.formulaSeparator === ';') {
        out.formulaSeparator = overrides.formulaSeparator;
      }
      if (typeof overrides.timezone === 'string' && overrides.timezone.trim().length >= 3) {
        out.timezone = overrides.timezone.trim();
      }
      if (typeof overrides.spreadsheetLocale === 'string' && overrides.spreadsheetLocale.trim().length >= 2) {
        out.spreadsheetLocale = overrides.spreadsheetLocale.trim();
      }
    }
    return out;
  }

  /**
   * Adapts a formula template using `{SEP}` placeholders to `,` or `;`.
   */
  function formatFormula(template, localeOrSep) {
    var sep = ',';
    if (localeOrSep === ';' || localeOrSep === ',') {
      sep = localeOrSep;
    } else if (localeOrSep === 'id' || localeOrSep === 'id_ID') {
      sep = ';';
    }
    return String(template || '').replace(/\{SEP\}/g, sep);
  }

  /**
   * Normalizes a Date or timestamp string to strict UTC ISO-8601 string (or empty string if invalid).
   */
  function normalizeTimestamp(input, timezone, utilitiesApi) {
    if (!input) return '';
    var dt = input instanceof Date ? input : new Date(input);
    if (isNaN(dt.getTime())) return '';
    if (utilitiesApi && typeof utilitiesApi.formatDate === 'function' && timezone) {
      return utilitiesApi.formatDate(dt, timezone, "yyyy-MM-dd'T'HH:mm:ss'Z'");
    }
    return dt.toISOString();
  }

  /**
   * Parses a locale-aware decimal string (e.g. "3,5" in id locale or "3.5" in en locale).
   */
  function parseLocaleNumber(val, locale) {
    if (typeof val === 'number') return isFinite(val) ? val : null;
    if (typeof val !== 'string') return null;
    var trimmed = val.trim();
    if (trimmed.length === 0) return null;
    var normalized = locale === 'id' ? trimmed.replace(',', '.') : trimmed;
    if (!/^-?[0-9]+(\.[0-9]+)?$/.test(normalized)) return null;
    var num = Number(normalized);
    return isFinite(num) ? num : null;
  }

  /**
   * Scans a sheet's cell values for spreadsheet formula error tokens.
   */
  function scanSheetForFormulaErrors(sheet) {
    var errors = [];
    if (!sheet || sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) {
      return { clean: true, errorCount: 0, errors: errors };
    }
    var values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
    for (var r = 0; r < values.length; r++) {
      for (var c = 0; c < values[r].length; c++) {
        var cell = values[r][c];
        if (typeof cell === 'string' && FORMULA_ERRORS.indexOf(cell.trim()) !== -1) {
          errors.push({
            sheetName: sheet.getName(),
            row: r + 1,
            column: c + 1,
            errorToken: cell.trim()
          });
        }
      }
    }
    return {
      clean: errors.length === 0,
      errorCount: errors.length,
      errors: errors
    };
  }

  /**
   * Scans all sheets in a spreadsheet for formula errors.
   */
  function scanSpreadsheetForFormulaErrors(spreadsheet) {
    var allErrors = [];
    var sheets = spreadsheet ? spreadsheet.getSheets() : [];
    for (var i = 0; i < sheets.length; i++) {
      var res = scanSheetForFormulaErrors(sheets[i]);
      allErrors = allErrors.concat(res.errors);
    }
    return {
      clean: allErrors.length === 0,
      errorCount: allErrors.length,
      errors: allErrors
    };
  }

  return {
    FORMULA_ERRORS: FORMULA_ERRORS,
    LOCALE_PROFILES: LOCALE_PROFILES,
    getLocaleProfile: getLocaleProfile,
    formatFormula: formatFormula,
    normalizeTimestamp: normalizeTimestamp,
    parseLocaleNumber: parseLocaleNumber,
    scanSheetForFormulaErrors: scanSheetForFormulaErrors,
    scanSpreadsheetForFormulaErrors: scanSpreadsheetForFormulaErrors
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSALocaleAdapter;
}
