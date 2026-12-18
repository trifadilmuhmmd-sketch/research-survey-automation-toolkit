/**
 * src/core/stats/stats_engine.gs — Statistical Preparation Foundation
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * Responsibilities:
 * - Automatic codebook generation from SurveySchema v1.0
 * - Numeric response encoding & categorical response encoding
 * - Missing value mapping (explicit negative codes)
 * - Wide-format transformation (analysis-ready rectangular table)
 * - Long-format transformation (tidy 1-observation-per-row table)
 * - Generic descriptive statistics (strictly excluding missing numeric codes from valid calculations)
 */

var RSAStatsEngine = (function () {
  'use strict';

  function getMissingNumericCodeSet(schema) {
    var set = {};
    var cats = schema && schema.missingValuePolicy && Array.isArray(schema.missingValuePolicy.categories)
      ? schema.missingValuePolicy.categories
      : [];
    for (var i = 0; i < cats.length; i++) {
      if (typeof cats[i].numericCode === 'number') {
        set[cats[i].numericCode] = cats[i].code;
      }
    }
    // Always guard standard negative missing codes if policy is sparse
    if (Object.keys(set).length === 0) {
      set[-99] = 'SKIPPED_UNKNOWN_REASON';
      set[-98] = 'NOT_ASKED_BRANCH';
      set[-96] = 'PREFER_NOT_TO_SAY';
      set[-95] = 'NOT_APPLICABLE';
    }
    return set;
  }

  function isNumericQuestion(question) {
    if (!question) return false;
    if (question.type === 'SCALE') return true;
    if (question.type === 'TEXT' && question.validation && question.validation.kind === 'INTEGER_RANGE') return true;
    return false;
  }

  /**
   * Generates an automatic codebook from SurveySchema v1.0.
   */
  function generateCodebook(schema) {
    var variables = [];
    var sections = schema && Array.isArray(schema.sections) ? schema.sections : [];
    var missingCodes = schema && schema.missingValuePolicy && Array.isArray(schema.missingValuePolicy.categories)
      ? schema.missingValuePolicy.categories.map(function (c) {
          return { code: c.code, numericCode: c.numericCode, description: c.description };
        })
      : [];

    for (var i = 0; i < sections.length; i++) {
      var sec = sections[i];
      var qs = Array.isArray(sec.questions) ? sec.questions : [];
      for (var j = 0; j < qs.length; j++) {
        var q = qs[j];
        var valueLabels = {};
        if (Array.isArray(q.options)) {
          for (var o = 0; o < q.options.length; o++) {
            valueLabels[String(o + 1)] = q.options[o];
          }
        }
        var measurementLevel = 'NOMINAL';
        if (q.type === 'SCALE') measurementLevel = 'ORDINAL_SCALE';
        else if (isNumericQuestion(q)) measurementLevel = 'NUMERIC_INTEGER';
        else if (q.type === 'CHECKBOX') measurementLevel = 'MULTI_SELECT_BINARY';
        else if (q.type === 'TEXT' || q.type === 'PARAGRAPH_TEXT') measurementLevel = 'FREE_TEXT';

        variables.push({
          fieldCode: q.fieldCode,
          sectionId: sec.sectionId,
          type: q.type,
          role: q.role || 'UNSPECIFIED',
          title: q.title,
          required: Boolean(q.required),
          measurementLevel: measurementLevel,
          scaleBounds: q.scaleBounds ? { min: q.scaleBounds.min, max: q.scaleBounds.max } : null,
          valueLabels: valueLabels,
          exclusiveOptions: Array.isArray(q.exclusiveOptions) ? q.exclusiveOptions.slice() : [],
          missingCodes: missingCodes
        });
      }
    }

    return {
      surveyId: schema && schema.metadata ? schema.metadata.surveyId : 'UNKNOWN',
      instrumentVersion: schema && schema.metadata ? schema.metadata.instrumentVersion : '0.0.0',
      schemaVersion: schema ? schema.schemaVersion : '1.0.0',
      variableCount: variables.length,
      missingValuePolicy: missingCodes,
      variables: variables
    };
  }

  /**
   * Encodes a numeric question value; maps missing values to their configured negative numeric code.
   */
  function encodeNumericValue(question, value, missingClassification) {
    if (missingClassification && typeof missingClassification.numericCode === 'number') {
      return missingClassification.numericCode;
    }
    if (value === null || value === undefined || value === '') {
      return -99;
    }
    var num = typeof value === 'number' ? value : Number(value);
    if (!isFinite(num)) {
      return -99;
    }
    return num;
  }

  /**
   * Encodes a categorical question value (MULTIPLE_CHOICE/LIST -> 1..K; CHECKBOX -> binary map).
   */
  function encodeCategoricalValue(question, value, missingClassification) {
    if (missingClassification && typeof missingClassification.numericCode === 'number') {
      return missingClassification.numericCode;
    }
    var opts = Array.isArray(question.options) ? question.options : [];
    if (question.type === 'MULTIPLE_CHOICE' || question.type === 'LIST') {
      if (typeof value !== 'string' || value.trim() === '') return -99;
      var idx = opts.indexOf(value.trim());
      return idx !== -1 ? idx + 1 : 0; // 0 = Other / unlisted valid option
    }
    if (question.type === 'CHECKBOX') {
      var selected = Array.isArray(value) ? value : [];
      var binaryMap = {};
      for (var i = 0; i < opts.length; i++) {
        binaryMap[question.fieldCode + '__OPT_' + (i + 1)] = selected.indexOf(opts[i]) !== -1 ? 1 : 0;
      }
      return binaryMap;
    }
    return value;
  }

  function flattenQuestions(schema) {
    var list = [];
    var sections = schema && Array.isArray(schema.sections) ? schema.sections : [];
    for (var i = 0; i < sections.length; i++) {
      var qs = Array.isArray(sections[i].questions) ? sections[i].questions : [];
      for (var j = 0; j < qs.length; j++) {
        list.push({ sectionId: sections[i].sectionId, question: qs[j] });
      }
    }
    return list;
  }

  /**
   * Transforms QC-processed records into a wide-format analysis-ready dataset.
   */
  function toWideFormat(schema, qcResults, options) {
    var opts = options || {};
    var eligibleOnly = opts.eligibleOnly === true;
    var includeFreeText = opts.includeFreeText === true;
    var questions = flattenQuestions(schema);
    var list = Array.isArray(qcResults) ? qcResults : [];
    var rows = [];

    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!rec) continue;
      if (eligibleOnly && !rec.eligibleForAnalysis) continue;

      var row = {
        responseId: rec.responseId,
        autoRid: rec.autoRid || null,
        stage: rec.stage,
        qcStatus: rec.qcStatus,
        eligibleForAnalysis: Boolean(rec.eligibleForAnalysis)
      };

      var clean = rec.cleanAnswers || {};
      var missingMap = rec.missingClassifications || {};

      for (var qIdx = 0; qIdx < questions.length; qIdx++) {
        var q = questions[qIdx].question;
        var fc = q.fieldCode;
        var val = clean[fc];
        var mInfo = missingMap[fc] || null;

        if (isNumericQuestion(q)) {
          row[fc] = encodeNumericValue(q, val, mInfo);
        } else if (q.type === 'MULTIPLE_CHOICE' || q.type === 'LIST') {
          row[fc] = encodeCategoricalValue(q, val, mInfo);
        } else if (q.type === 'CHECKBOX') {
          var optsArr = Array.isArray(q.options) ? q.options : [];
          if (mInfo && typeof mInfo.numericCode === 'number') {
            for (var o = 0; o < optsArr.length; o++) {
              row[fc + '__OPT_' + (o + 1)] = mInfo.numericCode;
            }
          } else {
            var binMap = encodeCategoricalValue(q, val, null);
            var bKeys = Object.keys(binMap);
            for (var b = 0; b < bKeys.length; b++) {
              row[bKeys[b]] = binMap[bKeys[b]];
            }
          }
        } else if (includeFreeText) {
          row[fc] = mInfo ? mInfo.code : (val !== null && val !== undefined ? String(val) : '');
        }
      }

      rows.push(row);
    }

    return {
      format: 'WIDE',
      rowCount: rows.length,
      columns: rows.length > 0 ? Object.keys(rows[0]) : [],
      rows: rows
    };
  }

  /**
   * Transforms QC-processed records into a tidy long-format dataset.
   */
  function toLongFormat(schema, qcResults, options) {
    var opts = options || {};
    var eligibleOnly = opts.eligibleOnly === true;
    var includeFreeText = opts.includeFreeText === true;
    var questions = flattenQuestions(schema);
    var list = Array.isArray(qcResults) ? qcResults : [];
    var rows = [];

    for (var i = 0; i < list.length; i++) {
      var rec = list[i];
      if (!rec) continue;
      if (eligibleOnly && !rec.eligibleForAnalysis) continue;

      var clean = rec.cleanAnswers || {};
      var missingMap = rec.missingClassifications || {};

      for (var qIdx = 0; qIdx < questions.length; qIdx++) {
        var q = questions[qIdx].question;
        var fc = q.fieldCode;
        var val = clean[fc];
        var mInfo = missingMap[fc] || null;

        if ((q.type === 'TEXT' || q.type === 'PARAGRAPH_TEXT') && !isNumericQuestion(q) && !includeFreeText) {
          continue;
        }

        if (q.type === 'CHECKBOX') {
          var optsArr = Array.isArray(q.options) ? q.options : [];
          var selected = Array.isArray(val) ? val : [];
          for (var o = 0; o < optsArr.length; o++) {
            rows.push({
              responseId: rec.responseId,
              autoRid: rec.autoRid || null,
              stage: rec.stage,
              fieldCode: fc,
              optionCode: o + 1,
              optionLabel: optsArr[o],
              questionType: q.type,
              encodedValue: mInfo ? mInfo.numericCode : (selected.indexOf(optsArr[o]) !== -1 ? 1 : 0),
              isMissing: Boolean(mInfo),
              missingCode: mInfo ? mInfo.code : null
            });
          }
          continue;
        }

        var encoded;
        if (isNumericQuestion(q)) {
          encoded = encodeNumericValue(q, val, mInfo);
        } else if (q.type === 'MULTIPLE_CHOICE' || q.type === 'LIST') {
          encoded = encodeCategoricalValue(q, val, mInfo);
        } else {
          encoded = mInfo ? mInfo.code : val;
        }

        rows.push({
          responseId: rec.responseId,
          autoRid: rec.autoRid || null,
          stage: rec.stage,
          fieldCode: fc,
          optionCode: null,
          optionLabel: null,
          questionType: q.type,
          encodedValue: encoded,
          isMissing: Boolean(mInfo),
          missingCode: mInfo ? mInfo.code : null
        });
      }
    }

    return {
      format: 'LONG',
      rowCount: rows.length,
      rows: rows
    };
  }

  function computeQuantile(sortedArr, p) {
    if (sortedArr.length === 0) return null;
    if (sortedArr.length === 1) return sortedArr[0];
    var idx = (sortedArr.length - 1) * p;
    var lo = Math.floor(idx);
    var hi = Math.ceil(idx);
    if (lo === hi) return sortedArr[lo];
    return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (idx - lo);
  }

  function round4(n) {
    return n === null || n === undefined || !isFinite(n) ? null : Math.round(n * 10000) / 10000;
  }

  /**
   * Computes generic descriptive statistics while STRICTLY excluding missing numeric codes.
   */
  function computeDescriptiveStats(schema, qcResults, options) {
    var opts = options || {};
    var eligibleOnly = opts.eligibleOnly !== false; // Default true!
    var missingCodeSet = getMissingNumericCodeSet(schema);
    var questions = flattenQuestions(schema);
    var list = Array.isArray(qcResults) ? qcResults : [];

    var filtered = [];
    for (var i = 0; i < list.length; i++) {
      if (!list[i]) continue;
      if (eligibleOnly && !list[i].eligibleForAnalysis) continue;
      filtered.push(list[i]);
    }

    var numericStats = {};
    var categoricalStats = {};

    for (var qIdx = 0; qIdx < questions.length; qIdx++) {
      var q = questions[qIdx].question;
      var fc = q.fieldCode;

      if (isNumericQuestion(q)) {
        var validValues = [];
        var missingBreakdown = {};
        var nMissing = 0;

        for (var r = 0; r < filtered.length; r++) {
          var rec = filtered[r];
          var mInfo = rec.missingClassifications ? rec.missingClassifications[fc] : null;
          var encoded = encodeNumericValue(q, rec.cleanAnswers ? rec.cleanAnswers[fc] : null, mInfo);

          // Strict guard: never include any configured missing numeric code or <= -1 missing sentinel
          if (mInfo || Object.prototype.hasOwnProperty.call(missingCodeSet, encoded)) {
            nMissing++;
            var mLabel = mInfo ? mInfo.code : missingCodeSet[encoded];
            missingBreakdown[mLabel] = (missingBreakdown[mLabel] || 0) + 1;
          } else if (typeof encoded === 'number' && isFinite(encoded)) {
            validValues.push(encoded);
          }
        }

        validValues.sort(function (a, b) { return a - b; });
        var nValid = validValues.length;
        var mean = null;
        var sd = null;
        var min = null;
        var max = null;
        var median = null;
        var q1 = null;
        var q3 = null;
        var iqr = null;

        if (nValid > 0) {
          var sum = 0;
          for (var v = 0; v < nValid; v++) sum += validValues[v];
          mean = sum / nValid;
          min = validValues[0];
          max = validValues[nValid - 1];
          median = computeQuantile(validValues, 0.5);
          q1 = computeQuantile(validValues, 0.25);
          q3 = computeQuantile(validValues, 0.75);
          iqr = q3 - q1;

          if (nValid > 1) {
            var sqDiffSum = 0;
            for (var d = 0; d < nValid; d++) {
              var diff = validValues[d] - mean;
              sqDiffSum += diff * diff;
            }
            sd = Math.sqrt(sqDiffSum / (nValid - 1));
          } else {
            sd = 0;
          }
        }

        numericStats[fc] = {
          fieldCode: fc,
          nTotal: filtered.length,
          nValid: nValid,
          nMissing: nMissing,
          missingBreakdown: missingBreakdown,
          mean: round4(mean),
          sd: round4(sd),
          min: round4(min),
          q1: round4(q1),
          median: round4(median),
          q3: round4(q3),
          max: round4(max),
          iqr: round4(iqr)
        };
      } else if (q.type === 'MULTIPLE_CHOICE' || q.type === 'LIST' || q.type === 'CHECKBOX') {
        var counts = {};
        var catMissing = {};
        var catNValid = 0;
        var catNMissing = 0;

        for (var cr = 0; cr < filtered.length; cr++) {
          var cRec = filtered[cr];
          var cmInfo = cRec.missingClassifications ? cRec.missingClassifications[fc] : null;
          var cVal = cRec.cleanAnswers ? cRec.cleanAnswers[fc] : null;

          if (cmInfo || cVal === null || cVal === undefined || (Array.isArray(cVal) && cVal.length === 0)) {
            catNMissing++;
            var cmCode = cmInfo ? cmInfo.code : 'SKIPPED_UNKNOWN_REASON';
            catMissing[cmCode] = (catMissing[cmCode] || 0) + 1;
          } else if (q.type === 'CHECKBOX' && Array.isArray(cVal)) {
            catNValid++;
            for (var sIdx = 0; sIdx < cVal.length; sIdx++) {
              counts[cVal[sIdx]] = (counts[cVal[sIdx]] || 0) + 1;
            }
          } else {
            catNValid++;
            var key = String(cVal);
            counts[key] = (counts[key] || 0) + 1;
          }
        }

        var frequencies = {};
        var fKeys = Object.keys(counts);
        for (var fk = 0; fk < fKeys.length; fk++) {
          var optName = fKeys[fk];
          var cnt = counts[optName];
          frequencies[optName] = {
            count: cnt,
            validPercent: catNValid > 0 ? round4((cnt / catNValid) * 100) : 0,
            totalPercent: filtered.length > 0 ? round4((cnt / filtered.length) * 100) : 0
          };
        }

        categoricalStats[fc] = {
          fieldCode: fc,
          type: q.type,
          nTotal: filtered.length,
          nValid: catNValid,
          nMissing: catNMissing,
          missingBreakdown: catMissing,
          frequencies: frequencies
        };
      }
    }

    return {
      sampleSizeTotal: list.length,
      sampleSizeAnalyzed: filtered.length,
      eligibleOnlyFilter: eligibleOnly,
      missingCodesExcluded: Object.keys(missingCodeSet).map(Number),
      numeric: numericStats,
      categorical: categoricalStats
    };
  }

  return {
    getMissingNumericCodeSet: getMissingNumericCodeSet,
    generateCodebook: generateCodebook,
    encodeNumericValue: encodeNumericValue,
    encodeCategoricalValue: encodeCategoricalValue,
    toWideFormat: toWideFormat,
    toLongFormat: toLongFormat,
    computeDescriptiveStats: computeDescriptiveStats
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAStatsEngine;
}
