/**
 * src/core/sync/qc_integration.gs — Automatic Quality Control & Stats Sheet Integration (Phase 03A)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js offline mock runtime.
 *
 * Connects synced RAW records to Phase 02B Core Engine modules:
 *   RAW -> RSADataValidator -> RSADedupEngine -> RSAQualityControl ->
 *   CLEAN + UNIQUE + QC_LOG + REASONS + MULTI + ROUTES + RSAStatsEngine
 *
 * Guarantees:
 * - RAW rows are NEVER modified or deleted (even if QC fails)
 * - Soft duplicates are NEVER auto-deleted (and pattern matching is disabled by default)
 * - Missing values remain explicitly coded and excluded from valid numeric statistics
 * - Audit logs contain ONLY sanitized metadata (zero respondent answer text)
 */

var RSAQCIntegration = (function () {
  'use strict';

  function resolveDep(globalName, nodePath) {
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName];
    if (typeof require === 'function' && nodePath) return require(nodePath);
    return null;
  }

  function rewriteDerivedTab(sheet, headers, rows, sanitizeFn) {
    if (!sheet) return;
    sheet.clear();
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (typeof sheet.setFrozenRows === 'function') sheet.setFrozenRows(1);
    if (rows.length > 0) {
      var safeRows = rows.map(function (r) { return sanitizeFn(r); });
      sheet.getRange(2, 1, safeRows.length, headers.length).setValues(safeRows);
    }
  }

  function buildQuestionTypeMap(schema) {
    var map = {};
    var sections = (schema && schema.sections) || [];
    for (var i = 0; i < sections.length; i++) {
      var qs = sections[i].questions || [];
      for (var j = 0; j < qs.length; j++) {
        map[qs[j].fieldCode] = qs[j].type;
      }
    }
    return map;
  }

  /**
   * Executes QC & Statistical Preparation over all rows currently in RAW,
   * populating CLEAN, UNIQUE, QC_LOG, REASONS, MULTI, ROUTES and updating REGISTRY & SCREEN_LOG.
   */
  function runQCOnSpreadsheet(params) {
    var p = params || {};
    var schema = p.schema;
    var spreadsheet = p.spreadsheet;
    var stage = p.stage || (schema && schema.stages && schema.stages.defaultStage) || 'PILOT';

    var ConfigEngine = p.configEngine || resolveDep('RSAConfig', '../config/config_engine.gs');
    var SheetsBuilder = p.sheetsBuilder || resolveDep('RSASheetsBuilder', '../sheets/sheets_builder.gs');
    var LocaleAdapter = p.localeAdapter || resolveDep('RSALocaleAdapter', '../sheets/locale_adapter.gs');
    var SyncEngine = p.syncEngine || resolveDep('RSASyncEngine', './sync_engine.gs');
    var DataValidator = p.dataValidator || resolveDep('RSADataValidator', '../validation/data_validator.gs');
    var DedupEngine = p.dedupEngine || resolveDep('RSADedupEngine', '../dedup/dedup_engine.gs');
    var QCEngine = p.qcEngine || resolveDep('RSAQualityControl', '../qc/qc_engine.gs');
    var StatsEngine = p.statsEngine || resolveDep('RSAStatsEngine', '../stats/stats_engine.gs');

    var rawSheet = spreadsheet.getSheetByName('RAW');
    var auditSheet = spreadsheet.getSheetByName('AUDIT_LOG');
    var headerDefs = SheetsBuilder.buildTabHeaderDefinitions(schema);
    var fieldCodes = headerDefs.RAW.slice(7);
    var qTypeMap = buildQuestionTypeMap(schema);
    var nowUtc = LocaleAdapter.normalizeTimestamp(new Date(), (schema.metadata && schema.metadata.timezone) || 'UTC', p.utilities);

    function appendAudit(eventName, status, count, details) {
      if (!auditSheet) return;
      var safePayload = ConfigEngine.sanitizeLogPayload({
        event: eventName,
        stage: stage,
        status: status,
        count: count,
        reasonCode: details || ''
      });
      auditSheet.appendRow(SheetsBuilder.sanitizeRowForSheet([
        nowUtc,
        safePayload.event || eventName,
        safePayload.stage || stage,
        safePayload.status || status,
        safePayload.count !== undefined ? safePayload.count : 0,
        safePayload.reasonCode || ''
      ]));
    }

    try {
      // Optional fault injection point for testing QC resilience without RAW loss
      if (typeof p.onBeforeQC === 'function') {
        p.onBeforeQC();
      }

      var rawObjects = SyncEngine.readSheetRowsAsObjects(rawSheet);
      var responses = [];
      for (var i = 0; i < rawObjects.length; i++) {
        var r = rawObjects[i];
        var answers = {};
        for (var f = 0; f < fieldCodes.length; f++) {
          var fc = fieldCodes[f];
          var cellVal = r[fc];
          if (qTypeMap[fc] === 'CHECKBOX' && typeof cellVal === 'string' && cellVal.trim().length > 0) {
            answers[fc] = cellVal.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
          } else {
            answers[fc] = cellVal;
          }
        }
        responses.push({
          responseId: String(r.FORM_RESPONSE_ID),
          timestamp: String(r.SUBMITTED_AT_UTC || ''),
          stage: String(r.STAGE || stage),
          autoRid: String(r.AUTO_RID || ''),
          autoSessionId: String(r.AUTO_SESSION_ID || ''),
          answers: answers
        });
      }

      var valBatch = DataValidator.validateBatch(schema, responses, { stage: stage });
      var dedupBatch = DedupEngine.analyzeDuplicates(schema, responses, {
        stage: stage,
        enablePatternMatching: p.enablePatternMatching === true
      });
      var qcBatch = QCEngine.evaluateBatch(schema, valBatch.results, dedupBatch.assessments, {
        expectedStage: p.enforceExpectedStage !== false ? stage : null,
        allowPilotAnalysis: Boolean(p.allowPilotAnalysis)
      });

      // Preserve exact AUTO_RID & AUTO_SESSION_ID from RAW
      for (var qIdx = 0; qIdx < qcBatch.results.length; qIdx++) {
        qcBatch.results[qIdx].autoRid = responses[qIdx].autoRid || qcBatch.results[qIdx].autoRid;
        qcBatch.results[qIdx].autoSessionId = responses[qIdx].autoSessionId || qcBatch.results[qIdx].autoSessionId;
      }

      var sanitize = SheetsBuilder.sanitizeRowForSheet;

      // 1. QC_LOG & REASONS
      var qcLogRows = [];
      var reasonRows = [];
      var cleanRows = [];
      var routeRows = [];
      var uniqueRows = [];
      var seenUniqueIds = {};

      for (var idx = 0; idx < qcBatch.results.length; idx++) {
        var qRes = qcBatch.results[idx];
        var vRes = valBatch.results[idx];
        var rcList = qRes.reasonCodes.map(function (rc) { return rc.code; }).join(',');

        qcLogRows.push([
          qRes.responseId,
          qRes.autoRid,
          qRes.stage,
          qRes.qcStatus,
          qRes.eligibleForAnalysis ? 'TRUE' : 'FALSE',
          qRes.isComplete ? 'TRUE' : 'FALSE',
          qRes.hasExclusiveConflict ? 'TRUE' : 'FALSE',
          qRes.hasBranchOrphan ? 'TRUE' : 'FALSE',
          rcList
        ]);

        for (var rIdx = 0; rIdx < qRes.reasonCodes.length; rIdx++) {
          var reason = qRes.reasonCodes[rIdx];
          reasonRows.push([
            qRes.responseId,
            qRes.autoRid,
            qRes.stage,
            reason.code,
            reason.fieldCode || '',
            reason.severity,
            reason.explanation
          ]);
        }

        // CLEAN row (uses cleanAnswers with orphans removed; missing codes preserved via wide encoding)
        var cleanRow = [
          qRes.responseId,
          qRes.autoRid,
          qRes.stage,
          qRes.qcStatus,
          qRes.eligibleForAnalysis ? 'TRUE' : 'FALSE'
        ];
        for (var c = 0; c < fieldCodes.length; c++) {
          var code = fieldCodes[c];
          var mInfo = qRes.missingClassifications ? qRes.missingClassifications[code] : null;
          var cVal = qRes.cleanAnswers[code];
          if (mInfo && typeof mInfo.numericCode === 'number') {
            cleanRow.push(mInfo.numericCode);
          } else if (Array.isArray(cVal)) {
            cleanRow.push(cVal.join(', '));
          } else {
            cleanRow.push(cVal === null || cVal === undefined ? '' : cVal);
          }
        }
        cleanRows.push(cleanRow);

        routeRows.push([
          qRes.responseId,
          qRes.autoRid,
          qRes.stage,
          (vRes.reachedSections || []).join(' -> '),
          (vRes.skippedSections || []).join(', '),
          (vRes.orphanFields || []).join(', ')
        ]);

        // UNIQUE: strictly deduplicated non-exact-duplicate records (no double counting!)
        if (qRes.qcStatus !== 'DUPLICATE_EXACT' && !seenUniqueIds[qRes.responseId]) {
          seenUniqueIds[qRes.responseId] = true;
          uniqueRows.push([
            qRes.responseId,
            qRes.autoRid,
            qRes.autoSessionId,
            qRes.stage,
            qRes.qcStatus,
            qRes.eligibleForAnalysis ? 'TRUE' : 'FALSE'
          ]);
        }
      }

      // MULTI: tidy long-format checkbox & variable rows from RSAStatsEngine
      var longFmt = StatsEngine.toLongFormat(schema, qcBatch.results, { eligibleOnly: false });
      var multiRows = longFmt.rows
        .filter(function (row) { return row.questionType === 'CHECKBOX'; })
        .map(function (row) {
          return [
            row.responseId,
            row.autoRid || '',
            row.stage,
            row.fieldCode,
            row.optionCode,
            row.optionLabel,
            row.encodedValue,
            row.isMissing ? 'TRUE' : 'FALSE',
            row.missingCode || ''
          ];
        });

      rewriteDerivedTab(spreadsheet.getSheetByName('QC_LOG'), headerDefs.QC_LOG, qcLogRows, sanitize);
      rewriteDerivedTab(spreadsheet.getSheetByName('REASONS'), headerDefs.REASONS, reasonRows, sanitize);
      rewriteDerivedTab(spreadsheet.getSheetByName('CLEAN'), headerDefs.CLEAN, cleanRows, sanitize);
      rewriteDerivedTab(spreadsheet.getSheetByName('ROUTES'), headerDefs.ROUTES, routeRows, sanitize);
      rewriteDerivedTab(spreadsheet.getSheetByName('UNIQUE'), headerDefs.UNIQUE, uniqueRows, sanitize);
      rewriteDerivedTab(spreadsheet.getSheetByName('MULTI'), headerDefs.MULTI, multiRows, sanitize);

      // Update REGISTRY & SCREEN_LOG status columns in-place (preserving 1:1 row parity)
      var regSheet = spreadsheet.getSheetByName('REGISTRY');
      var scrSheet = spreadsheet.getSheetByName('SCREEN_LOG');
      if (regSheet && regSheet.getLastRow() >= 2) {
        var qcById = {};
        var valById = {};
        for (var m = 0; m < qcBatch.results.length; m++) {
          qcById[qcBatch.results[m].responseId] = qcBatch.results[m];
          valById[valBatch.results[m].responseId] = valBatch.results[m];
        }
        var regVals = regSheet.getRange(2, 1, regSheet.getLastRow() - 1, 8).getValues();
        for (var rRow = 0; rRow < regVals.length; rRow++) {
          var idKey = String(regVals[rRow][2]);
          if (qcById[idKey]) {
            regVals[rRow][6] = qcById[idKey].qcStatus;
            regVals[rRow][7] = qcById[idKey].eligibleForAnalysis ? 'TRUE' : 'FALSE';
          }
        }
        regSheet.getRange(2, 1, regVals.length, 8).setValues(regVals);

        if (scrSheet && scrSheet.getLastRow() >= 2) {
          var scrVals = scrSheet.getRange(2, 1, scrSheet.getLastRow() - 1, 8).getValues();
          for (var sRow = 0; sRow < scrVals.length; sRow++) {
            var sId = String(scrVals[sRow][0]);
            if (qcById[sId] && valById[sId]) {
              scrVals[sRow][3] = (valById[sId].reachedSections || []).join(' -> ');
              scrVals[sRow][4] = (valById[sId].skippedSections || []).join(', ');
              scrVals[sRow][5] = qcById[sId].qcStatus === 'INELIGIBLE_NO_CONSENT' ? 'FALSE' : 'TRUE';
              scrVals[sRow][6] = qcById[sId].qcStatus === 'INELIGIBLE_SCREENING' ? 'FALSE' : 'TRUE';
              scrVals[sRow][7] = nowUtc;
            }
          }
          scrSheet.getRange(2, 1, scrVals.length, 8).setValues(scrVals);
        }
      }

      // Compute generic descriptive statistics (missing codes strictly excluded!)
      var descriptiveStats = StatsEngine.computeDescriptiveStats(schema, qcBatch.results, {
        eligibleOnly: true
      });

      appendAudit('QC_COMPLETED', 'OK', qcBatch.summary.eligibleForAnalysisCount, 'DERIVED_TABS_UPDATED');

      return {
        ok: true,
        rawCountPreserved: rawObjects.length,
        dedupSummary: {
          exactDuplicateCount: dedupBatch.exactDuplicateCount,
          softDuplicateCandidateCount: dedupBatch.softDuplicateCandidateCount,
          patternMatchingEnabled: dedupBatch.patternMatchingEnabled,
          autoDeletedCount: 0
        },
        qcSummary: qcBatch.summary,
        uniqueRowCount: uniqueRows.length,
        descriptiveStats: descriptiveStats
      };
    } catch (err) {
      // CRITICAL: QC failure MUST NOT lose or alter any RAW data!
      var rawPreservedCount = rawSheet ? Math.max(0, rawSheet.getLastRow() - 1) : 0;
      appendAudit('QC_FAILED_RAW_PRESERVED', 'ERROR', rawPreservedCount, 'QC_EXCEPTION_ISOLATED');
      return {
        ok: false,
        rawCountPreserved: rawPreservedCount,
        errorCode: 'QC_PIPELINE_ERROR',
        errorMessage: 'QC processing failed safely without modifying RAW data.'
      };
    }
  }

  return {
    runQCOnSpreadsheet: runQCOnSpreadsheet
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAQCIntegration;
}
