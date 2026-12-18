/**
 * src/core/validation/data_validator.gs — Data Validation Engine
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * Responsibilities:
 * - Text, Numeric, Single-choice, Multiple-choice, and Date validation
 * - Required answer checking (branch-aware)
 * - Invalid option detection & exclusive option conflict detection
 * - Conditional branching path resolution & orphan answer detection
 * - Missing answer classification without fabricating reasons
 * - Normalized response structure while preserving raw answers completely untouched
 * - Privacy-safe structured issues (never embeds raw respondent answer text in messages)
 */

var RSADataValidator = (function () {
  'use strict';

  var REFUSAL_PATTERNS = [
    'prefer not to say',
    'tidak ingin menjawab',
    'memilih tidak menjawab',
    'refuse to answer'
  ];

  var NA_PATTERNS = [
    'not applicable',
    'tidak berlaku',
    'n/a'
  ];

  function deepClone(val) {
    if (val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) {
      var arr = [];
      for (var i = 0; i < val.length; i++) arr.push(deepClone(val[i]));
      return arr;
    }
    var out = {};
    var keys = Object.keys(val);
    for (var k = 0; k < keys.length; k++) out[keys[k]] = deepClone(val[keys[k]]);
    return out;
  }

  function makeIssue(code, fieldCode, sectionId, severity, message) {
    return {
      code: code,
      fieldCode: fieldCode,
      sectionId: sectionId,
      severity: severity,
      message: message
    };
  }

  function isBlankValue(val) {
    if (val === undefined || val === null) return true;
    if (typeof val === 'string') return val.trim() === '';
    if (Array.isArray(val)) return val.length === 0;
    return false;
  }

  function lookupMissingPolicy(schema) {
    var map = {
      NOT_ASKED_BRANCH: -98,
      SKIPPED_UNKNOWN_REASON: -99,
      REFUSED: -96,
      NOT_APPLICABLE: -95
    };
    var codeMap = {
      NOT_ASKED_BRANCH: 'NOT_ASKED_BRANCH',
      SKIPPED_UNKNOWN_REASON: 'SKIPPED_UNKNOWN_REASON',
      REFUSED: 'PREFER_NOT_TO_SAY',
      NOT_APPLICABLE: 'NOT_APPLICABLE'
    };

    var cats = schema && schema.missingValuePolicy && Array.isArray(schema.missingValuePolicy.categories)
      ? schema.missingValuePolicy.categories
      : [];

    for (var i = 0; i < cats.length; i++) {
      var c = cats[i];
      if (!c || typeof c.code !== 'string') continue;
      if (c.code === 'NOT_ASKED_BRANCH') {
        map.NOT_ASKED_BRANCH = c.numericCode;
        codeMap.NOT_ASKED_BRANCH = c.code;
      } else if (c.code === 'SKIPPED_UNKNOWN_REASON') {
        map.SKIPPED_UNKNOWN_REASON = c.numericCode;
        codeMap.SKIPPED_UNKNOWN_REASON = c.code;
      } else if (c.code === 'PREFER_NOT_TO_SAY' || c.code === 'TIDAK_INGIN_MENJAWAB') {
        map.REFUSED = c.numericCode;
        codeMap.REFUSED = c.code;
      } else if (c.code === 'NOT_APPLICABLE' || c.code === 'TIDAK_BERLAKU') {
        map.NOT_APPLICABLE = c.numericCode;
        codeMap.NOT_APPLICABLE = c.code;
      }
    }
    return { numeric: map, codes: codeMap };
  }

  function classifySpecialMissingText(val, policy) {
    if (typeof val !== 'string') return null;
    var lower = val.trim().toLowerCase();
    for (var i = 0; i < REFUSAL_PATTERNS.length; i++) {
      if (lower === REFUSAL_PATTERNS[i]) {
        return { code: policy.codes.REFUSED, numericCode: policy.numeric.REFUSED };
      }
    }
    for (var j = 0; j < NA_PATTERNS.length; j++) {
      if (lower === NA_PATTERNS[j]) {
        return { code: policy.codes.NOT_APPLICABLE, numericCode: policy.numeric.NOT_APPLICABLE };
      }
    }
    return null;
  }

  /**
   * Strict ISO YYYY-MM-DD calendar date parser & validator.
   */
  function parseStrictIsoDate(val) {
    if (val instanceof Date && !isNaN(val.getTime())) {
      var y = val.getUTCFullYear();
      var m = val.getUTCMonth() + 1;
      var d = val.getUTCDate();
      var pad = function (n) { return n < 10 ? '0' + n : String(n); };
      return { valid: true, iso: y + '-' + pad(m) + '-' + pad(d), year: y, month: m, day: d };
    }
    if (typeof val !== 'string') {
      return { valid: false, reason: 'VAL_DATE_FORMAT' };
    }
    var trimmed = val.trim();
    var match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(trimmed);
    if (!match) {
      return { valid: false, reason: 'VAL_DATE_FORMAT' };
    }
    var year = parseInt(match[1], 10);
    var month = parseInt(match[2], 10);
    var day = parseInt(match[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return { valid: false, reason: 'VAL_DATE_INVALID_CALENDAR' };
    }
    var dt = new Date(Date.UTC(year, month - 1, day));
    if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
      return { valid: false, reason: 'VAL_DATE_INVALID_CALENDAR' };
    }
    return { valid: true, iso: trimmed, year: year, month: month, day: day };
  }

  /**
   * Resolves the ordered list of sections that should be reached given rawAnswers.
   */
  function resolveExpectedPath(schema, rawAnswers) {
    var sections = schema && Array.isArray(schema.sections) ? schema.sections : [];
    if (sections.length === 0) {
      return { reachedSections: [], skippedSections: [], terminatedBy: 'EMPTY_SCHEMA' };
    }

    var sectionById = {};
    var i;
    for (i = 0; i < sections.length; i++) {
      sectionById[sections[i].sectionId] = sections[i];
    }

    var reached = [];
    var reachedSet = {};
    var current = sections[0];
    var guardSteps = 0;
    var maxSteps = sections.length + 2;
    var terminatedBy = 'SUBMIT';

    while (current && guardSteps < maxSteps) {
      guardSteps++;
      if (reachedSet[current.sectionId]) {
        terminatedBy = 'CYCLE_GUARD';
        break;
      }
      reached.push(current.sectionId);
      reachedSet[current.sectionId] = true;

      var nextTarget = current.defaultNext || 'SUBMIT';
      var qs = Array.isArray(current.questions) ? current.questions : [];
      for (var qIdx = 0; qIdx < qs.length; qIdx++) {
        var q = qs[qIdx];
        if (q.branches && typeof q.branches === 'object') {
          var ans = rawAnswers ? rawAnswers[q.fieldCode] : undefined;
          if (typeof ans === 'string' && Object.prototype.hasOwnProperty.call(q.branches, ans.trim())) {
            nextTarget = q.branches[ans.trim()];
          }
        }
      }

      if (nextTarget === 'SUBMIT' || !sectionById[nextTarget]) {
        terminatedBy = nextTarget === 'SUBMIT' ? 'SUBMIT' : 'BROKEN_TARGET';
        break;
      }
      current = sectionById[nextTarget];
    }

    var skipped = [];
    for (i = 0; i < sections.length; i++) {
      if (!reachedSet[sections[i].sectionId]) {
        skipped.push(sections[i].sectionId);
      }
    }

    return {
      reachedSections: reached,
      skippedSections: skipped,
      terminatedBy: terminatedBy
    };
  }

  /**
   * Validates a single question's answer. Returns { normalizedValue, issues, missing }.
   */
  function validateQuestionAnswer(question, rawValue, sectionId, policy) {
    var issues = [];
    var fc = question.fieldCode;

    // 1. Blank check
    if (isBlankValue(rawValue)) {
      if (question.required) {
        issues.push(makeIssue('VAL_REQUIRED_MISSING', fc, sectionId, 'ERROR', 'Required answer missing for ' + fc + '.'));
      }
      return {
        normalizedValue: null,
        issues: issues,
        missing: { code: policy.codes.SKIPPED_UNKNOWN_REASON, numericCode: policy.numeric.SKIPPED_UNKNOWN_REASON }
      };
    }

    // 2. Explicit refusal / N/A classification on choice or text
    var specialMissing = classifySpecialMissingText(rawValue, policy);

    // 3. Type-specific validation
    if (question.type === 'TEXT' || question.type === 'PARAGRAPH_TEXT') {
      if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
        issues.push(makeIssue('VAL_INVALID_TEXT_TYPE', fc, sectionId, 'ERROR', 'Expected text value for ' + fc + '.'));
        return { normalizedValue: null, issues: issues, missing: null };
      }
      var strVal = String(rawValue).trim();
      var valRule = question.validation;

      if (valRule && valRule.kind === 'INTEGER_RANGE') {
        if (!/^-?[0-9]+$/.test(strVal)) {
          issues.push(makeIssue('VAL_NOT_INTEGER', fc, sectionId, 'ERROR', 'Expected integer value for ' + fc + '.'));
          return { normalizedValue: null, issues: issues, missing: null };
        }
        var intVal = parseInt(strVal, 10);
        if (typeof valRule.min === 'number' && intVal < valRule.min) {
          issues.push(makeIssue('VAL_NUMERIC_BELOW_MIN', fc, sectionId, 'ERROR', 'Numeric value below minimum bound for ' + fc + '.'));
        }
        if (typeof valRule.max === 'number' && intVal > valRule.max) {
          issues.push(makeIssue('VAL_NUMERIC_ABOVE_MAX', fc, sectionId, 'ERROR', 'Numeric value above maximum bound for ' + fc + '.'));
        }
        return { normalizedValue: intVal, issues: issues, missing: null };
      }

      if (valRule && valRule.kind === 'REGEX' && typeof valRule.pattern === 'string') {
        var rx = new RegExp(valRule.pattern);
        if (!rx.test(strVal)) {
          issues.push(makeIssue('VAL_REGEX_MISMATCH', fc, sectionId, 'ERROR', 'Text value failed pattern validation for ' + fc + '.'));
        }
      }

      if (valRule && valRule.kind === 'DATE') {
        var parsedTextDate = parseStrictIsoDate(strVal);
        if (!parsedTextDate.valid) {
          issues.push(makeIssue(parsedTextDate.reason, fc, sectionId, 'ERROR', 'Invalid date value for ' + fc + '.'));
          return { normalizedValue: null, issues: issues, missing: null };
        }
        if (valRule.minDate && parsedTextDate.iso < valRule.minDate) {
          issues.push(makeIssue('VAL_DATE_BELOW_MIN', fc, sectionId, 'ERROR', 'Date value below minimum bound for ' + fc + '.'));
        }
        if (valRule.maxDate && parsedTextDate.iso > valRule.maxDate) {
          issues.push(makeIssue('VAL_DATE_ABOVE_MAX', fc, sectionId, 'ERROR', 'Date value above maximum bound for ' + fc + '.'));
        }
        return { normalizedValue: parsedTextDate.iso, issues: issues, missing: null };
      }

      if (typeof question.maxLength === 'number' && strVal.length > question.maxLength) {
        issues.push(makeIssue('VAL_TEXT_TOO_LONG', fc, sectionId, 'ERROR', 'Text value exceeds maximum length for ' + fc + '.'));
      }

      return { normalizedValue: strVal, issues: issues, missing: specialMissing };
    }

    if (question.type === 'DATE') {
      var parsedDate = parseStrictIsoDate(rawValue);
      if (!parsedDate.valid) {
        issues.push(makeIssue(parsedDate.reason, fc, sectionId, 'ERROR', 'Invalid date value for ' + fc + '.'));
        return { normalizedValue: null, issues: issues, missing: null };
      }
      var dateRule = question.validation || {};
      if (dateRule.minDate && parsedDate.iso < dateRule.minDate) {
        issues.push(makeIssue('VAL_DATE_BELOW_MIN', fc, sectionId, 'ERROR', 'Date value below minimum bound for ' + fc + '.'));
      }
      if (dateRule.maxDate && parsedDate.iso > dateRule.maxDate) {
        issues.push(makeIssue('VAL_DATE_ABOVE_MAX', fc, sectionId, 'ERROR', 'Date value above maximum bound for ' + fc + '.'));
      }
      return { normalizedValue: parsedDate.iso, issues: issues, missing: null };
    }

    if (question.type === 'SCALE') {
      var numStr = typeof rawValue === 'number' ? String(rawValue) : (typeof rawValue === 'string' ? rawValue.trim() : '');
      if (!/^-?[0-9]+$/.test(numStr)) {
        issues.push(makeIssue('VAL_SCALE_NOT_INTEGER', fc, sectionId, 'ERROR', 'Scale answer must be an integer for ' + fc + '.'));
        return { normalizedValue: null, issues: issues, missing: null };
      }
      var scaleNum = parseInt(numStr, 10);
      var bounds = question.scaleBounds;
      if (bounds) {
        if (typeof bounds.min === 'number' && scaleNum < bounds.min) {
          issues.push(makeIssue('VAL_SCALE_OUT_OF_RANGE', fc, sectionId, 'ERROR', 'Scale value below minimum bound for ' + fc + '.'));
        }
        if (typeof bounds.max === 'number' && scaleNum > bounds.max) {
          issues.push(makeIssue('VAL_SCALE_OUT_OF_RANGE', fc, sectionId, 'ERROR', 'Scale value above maximum bound for ' + fc + '.'));
        }
      }
      return { normalizedValue: scaleNum, issues: issues, missing: null };
    }

    if (question.type === 'MULTIPLE_CHOICE' || question.type === 'LIST') {
      if (typeof rawValue !== 'string') {
        issues.push(makeIssue('VAL_SINGLE_CHOICE_TYPE', fc, sectionId, 'ERROR', 'Single-choice answer must be a string for ' + fc + '.'));
        return { normalizedValue: null, issues: issues, missing: null };
      }
      var choice = rawValue.trim();
      var allowedOpts = Array.isArray(question.options) ? question.options : [];
      if (allowedOpts.indexOf(choice) === -1 && question.allowOther !== true) {
        issues.push(makeIssue('VAL_INVALID_OPTION', fc, sectionId, 'ERROR', 'Selected option is not in allowed list for ' + fc + '.'));
      }
      return { normalizedValue: choice, issues: issues, missing: specialMissing };
    }

    if (question.type === 'CHECKBOX') {
      var selections;
      if (Array.isArray(rawValue)) {
        selections = rawValue.slice();
      } else if (typeof rawValue === 'string') {
        selections = rawValue.split(',').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
      } else {
        issues.push(makeIssue('VAL_CHECKBOX_TYPE', fc, sectionId, 'ERROR', 'Multiple-choice answer must be an array or string for ' + fc + '.'));
        return { normalizedValue: null, issues: issues, missing: null };
      }

      if (selections.length === 0) {
        if (question.required) {
          issues.push(makeIssue('VAL_REQUIRED_MISSING', fc, sectionId, 'ERROR', 'Required checkbox answer missing for ' + fc + '.'));
        }
        return {
          normalizedValue: [],
          issues: issues,
          missing: { code: policy.codes.SKIPPED_UNKNOWN_REASON, numericCode: policy.numeric.SKIPPED_UNKNOWN_REASON }
        };
      }

      var normalizedList = [];
      var seenSet = {};
      var validOpts = Array.isArray(question.options) ? question.options : [];
      for (var i = 0; i < selections.length; i++) {
        var item = typeof selections[i] === 'string' ? selections[i].trim() : String(selections[i]);
        if (item.length === 0) continue;
        if (!seenSet[item]) {
          seenSet[item] = true;
          normalizedList.push(item);
        }
        if (validOpts.indexOf(item) === -1 && question.allowOther !== true) {
          issues.push(makeIssue('VAL_INVALID_OPTION', fc, sectionId, 'ERROR', 'Checkbox contains an option not in allowed list for ' + fc + '.'));
        }
      }

      // Exclusive option conflict check
      if (Array.isArray(question.exclusiveOptions) && normalizedList.length > 1) {
        for (var e = 0; e < question.exclusiveOptions.length; e++) {
          if (normalizedList.indexOf(question.exclusiveOptions[e]) !== -1) {
            issues.push(
              makeIssue(
                'VAL_EXCLUSIVE_OPTION_CONFLICT',
                fc,
                sectionId,
                'WARNING',
                'Exclusive option combined with other selections in ' + fc + '.'
              )
            );
            break;
          }
        }
      }

      return { normalizedValue: normalizedList, issues: issues, missing: null };
    }

    issues.push(makeIssue('VAL_UNSUPPORTED_QUESTION_TYPE', fc, sectionId, 'ERROR', 'Unsupported question type for ' + fc + '.'));
    return { normalizedValue: null, issues: issues, missing: null };
  }

  /**
   * Validates a full survey response against a SurveySchema v1.0 document.
   * Preserves rawAnswers untouched.
   */
  function validateResponse(schema, response, options) {
    var opts = options || {};
    var stage = (response && response.stage) || opts.stage || (schema && schema.stages && schema.stages.defaultStage) || 'PILOT';
    var responseId = response && response.responseId ? String(response.responseId) : null;
    var timestamp = response && response.timestamp ? String(response.timestamp) : null;
    var rawAnswersSnapshot = deepClone((response && response.answers) || {});
    var policy = lookupMissingPolicy(schema);

    var issues = [];
    if (!response || typeof response !== 'object') {
      issues.push(makeIssue('VAL_RESPONSE_NOT_OBJECT', null, null, 'ERROR', 'Response must be an object.'));
      return {
        responseId: responseId,
        timestamp: timestamp,
        stage: stage,
        rawAnswers: rawAnswersSnapshot,
        normalizedAnswers: {},
        missingClassifications: {},
        reachedSections: [],
        skippedSections: [],
        orphanFields: [],
        issues: issues,
        errorCount: issues.length,
        warningCount: 0,
        isValid: false
      };
    }

    if (!responseId) {
      issues.push(makeIssue('VAL_MISSING_RESPONSE_ID', null, null, 'ERROR', 'Response is missing responseId.'));
    }

    var pathInfo = resolveExpectedPath(schema, rawAnswersSnapshot);
    var reachedSet = {};
    var i, j;
    for (i = 0; i < pathInfo.reachedSections.length; i++) {
      reachedSet[pathInfo.reachedSections[i]] = true;
    }

    var normalizedAnswers = {};
    var missingClassifications = {};
    var orphanFields = [];
    var knownFieldCodes = {};

    var sections = schema && Array.isArray(schema.sections) ? schema.sections : [];
    for (i = 0; i < sections.length; i++) {
      var sec = sections[i];
      var isReached = Boolean(reachedSet[sec.sectionId]);
      var qs = Array.isArray(sec.questions) ? sec.questions : [];

      for (j = 0; j < qs.length; j++) {
        var q = qs[j];
        var fc = q.fieldCode;
        knownFieldCodes[fc] = true;
        var rawVal = rawAnswersSnapshot[fc];

        if (!isReached) {
          // Section should NOT have been asked
          missingClassifications[fc] = {
            code: policy.codes.NOT_ASKED_BRANCH,
            numericCode: policy.numeric.NOT_ASKED_BRANCH
          };
          normalizedAnswers[fc] = null;
          if (!isBlankValue(rawVal)) {
            orphanFields.push(fc);
            issues.push(
              makeIssue(
                'VAL_CONDITIONAL_ORPHAN_ANSWER',
                fc,
                sec.sectionId,
                'WARNING',
                'Answer provided for unreached conditional section question ' + fc + '.'
              )
            );
          }
          continue;
        }

        var qRes = validateQuestionAnswer(q, rawVal, sec.sectionId, policy);
        normalizedAnswers[fc] = qRes.normalizedValue;
        if (qRes.missing) {
          missingClassifications[fc] = qRes.missing;
        }
        for (var k = 0; k < qRes.issues.length; k++) {
          issues.push(qRes.issues[k]);
        }
      }
    }

    // Check for unknown/extra fields in rawAnswers
    var answerKeys = Object.keys(rawAnswersSnapshot);
    for (i = 0; i < answerKeys.length; i++) {
      if (!knownFieldCodes[answerKeys[i]]) {
        issues.push(
          makeIssue(
            'VAL_UNKNOWN_FIELD_CODE',
            answerKeys[i],
            null,
            'WARNING',
            'Response contains fieldCode not defined in schema: ' + answerKeys[i] + '.'
          )
        );
      }
    }

    var errorCount = 0;
    var warningCount = 0;
    for (i = 0; i < issues.length; i++) {
      if (issues[i].severity === 'ERROR') errorCount++;
      else warningCount++;
    }

    return {
      responseId: responseId,
      timestamp: timestamp,
      stage: stage,
      rawAnswers: rawAnswersSnapshot,
      normalizedAnswers: normalizedAnswers,
      missingClassifications: missingClassifications,
      reachedSections: pathInfo.reachedSections,
      skippedSections: pathInfo.skippedSections,
      orphanFields: orphanFields,
      issues: issues,
      errorCount: errorCount,
      warningCount: warningCount,
      isValid: errorCount === 0
    };
  }

  /**
   * Batch validates an array of responses.
   */
  function validateBatch(schema, responses, options) {
    var list = Array.isArray(responses) ? responses : [];
    var results = [];
    var validCount = 0;
    var invalidCount = 0;

    for (var i = 0; i < list.length; i++) {
      var res = validateResponse(schema, list[i], options);
      results.push(res);
      if (res.isValid) validCount++;
      else invalidCount++;
    }

    return {
      total: list.length,
      validCount: validCount,
      invalidCount: invalidCount,
      results: results
    };
  }

  return {
    parseStrictIsoDate: parseStrictIsoDate,
    resolveExpectedPath: resolveExpectedPath,
    validateQuestionAnswer: validateQuestionAnswer,
    validateResponse: validateResponse,
    validateBatch: validateBatch
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSADataValidator;
}
