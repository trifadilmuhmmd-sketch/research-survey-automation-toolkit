/**
 * src/core/qc/qc_engine.gs — Quality Control Engine
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * Responsibilities:
 * - Mutually exclusive, traceable QC status classification
 * - Incomplete response detection
 * - Invalid answer detection
 * - Exclusive option conflict detection
 * - Branch consistency checking & orphan cleanup (preserving rawAnswers untouched)
 * - Missing value classification summary
 * - Structured, explainable reason codes (zero raw respondent answer text)
 * - Analysis eligibility determination
 * - QC summary generation
 */

var RSAQualityControl = (function () {
  'use strict';

  var QC_STATUS = Object.freeze({
    STAGE_CONTAMINATION: 'STAGE_CONTAMINATION',
    PILOT_EXCLUDED: 'PILOT_EXCLUDED',
    DUPLICATE_EXACT: 'DUPLICATE_EXACT',
    INELIGIBLE_NO_CONSENT: 'INELIGIBLE_NO_CONSENT',
    INELIGIBLE_SCREENING: 'INELIGIBLE_SCREENING',
    INVALID_RESPONSE: 'INVALID_RESPONSE',
    POSSIBLE_DUPLICATE_REVIEW: 'POSSIBLE_DUPLICATE_REVIEW',
    REVIEW_CONFLICT: 'REVIEW_CONFLICT',
    VALID_COMPLETE: 'VALID_COMPLETE',
    VALID_PARTIAL: 'VALID_PARTIAL'
  });

  function makeReason(code, fieldCode, severity, explanation) {
    return {
      code: code,
      fieldCode: fieldCode || null,
      severity: severity || 'INFO',
      explanation: explanation
    };
  }

  function buildQuestionIndex(schema) {
    var byField = {};
    var bySection = {};
    var sections = schema && Array.isArray(schema.sections) ? schema.sections : [];
    for (var i = 0; i < sections.length; i++) {
      var sec = sections[i];
      bySection[sec.sectionId] = sec;
      var qs = Array.isArray(sec.questions) ? sec.questions : [];
      for (var j = 0; j < qs.length; j++) {
        byField[qs[j].fieldCode] = { question: qs[j], sectionId: sec.sectionId };
      }
    }
    return { byField: byField, bySection: bySection };
  }

  /**
   * Evaluates QC for a single validated response and its optional duplicate assessment.
   */
  function evaluateResponse(schema, validatedResponse, dedupAssessment, options) {
    var opts = options || {};
    var expectedStage = opts.expectedStage || null;
    var excludePilot = schema && schema.stages ? schema.stages.excludePilotFromMainQuota !== false : true;
    var stage = (validatedResponse && validatedResponse.stage) || 'PILOT';
    var responseId = validatedResponse ? validatedResponse.responseId : null;
    var qIndex = buildQuestionIndex(schema);

    var reasonCodes = [];
    var reachedSet = {};
    var reached = (validatedResponse && validatedResponse.reachedSections) || [];
    var i;
    for (i = 0; i < reached.length; i++) {
      reachedSet[reached[i]] = true;
    }

    // 1. Stage contamination check
    var isStageContaminated = false;
    if (expectedStage && stage !== expectedStage) {
      isStageContaminated = true;
      reasonCodes.push(
        makeReason(
          'QC_STAGE_CONTAMINATION',
          null,
          'CRITICAL',
          'Response stage "' + stage + '" does not match expected stage "' + expectedStage + '".'
        )
      );
    }

    // 2. Pilot exclusion check
    var isPilotExcluded = !isStageContaminated && stage === 'PILOT' && excludePilot && opts.allowPilotAnalysis !== true;
    if (isPilotExcluded) {
      reasonCodes.push(
        makeReason(
          'QC_PILOT_STAGE_EXCLUDED',
          null,
          'INFO',
          'Response belongs to PILOT stage and is excluded from MAIN analysis.'
        )
      );
    }

    // 3. Deduplication checks
    var isExactDuplicate = Boolean(dedupAssessment && dedupAssessment.isExactDuplicate);
    var isSoftDuplicate = Boolean(dedupAssessment && dedupAssessment.isSoftDuplicateCandidate);

    if (isExactDuplicate) {
      reasonCodes.push(
        makeReason(
          'QC_EXACT_DUPLICATE_ID',
          null,
          'ERROR',
          'Exact technical duplicate responseId detected; excluded from analysis.'
        )
      );
    }
    if (isSoftDuplicate) {
      reasonCodes.push(
        makeReason(
          'QC_POSSIBLE_DUPLICATE_REVIEW',
          null,
          'WARNING',
          'Anonymous pattern matches an earlier response within the soft-duplicate window; manual review required.'
        )
      );
    }

    // 4. Consent & Screening gate checks
    var failedConsent = false;
    var failedScreening = false;
    var fieldKeys = Object.keys(qIndex.byField);
    var normalized = (validatedResponse && validatedResponse.normalizedAnswers) || {};

    for (i = 0; i < fieldKeys.length; i++) {
      var fc = fieldKeys[i];
      var entry = qIndex.byField[fc];
      var q = entry.question;
      if (!reachedSet[entry.sectionId]) continue;

      var val = normalized[fc];
      if (q.role === 'CONSENT') {
        if (val === null || val === undefined || (q.branches && q.branches[val] === 'SUBMIT')) {
          failedConsent = true;
          reasonCodes.push(
            makeReason(
              'QC_CONSENT_DECLINED',
              fc,
              'INFO',
              'Respondent declined or did not complete informed consent.'
            )
          );
        }
      } else if (q.role === 'SCREENING') {
        if (q.branches && typeof val === 'string' && q.branches[val] === 'SUBMIT') {
          failedScreening = true;
          reasonCodes.push(
            makeReason(
              'QC_SCREENING_INELIGIBLE',
              fc,
              'INFO',
              'Respondent exited via screening gate on ' + fc + '.'
            )
          );
        }
      }
    }

    // 5. Inspect validation issues (invalid answers, exclusive option conflicts, branch orphans)
    var valIssues = (validatedResponse && validatedResponse.issues) || [];
    var hasCriticalValidationError = false;
    var hasExclusiveConflict = false;
    var hasBranchOrphan = false;

    for (i = 0; i < valIssues.length; i++) {
      var iss = valIssues[i];
      if (iss.code === 'VAL_EXCLUSIVE_OPTION_CONFLICT') {
        hasExclusiveConflict = true;
        reasonCodes.push(
          makeReason(
            'QC_EXCLUSIVE_OPTION_CONFLICT',
            iss.fieldCode,
            'WARNING',
            'Exclusive checkbox option was selected together with another option on ' + iss.fieldCode + '.'
          )
        );
      } else if (iss.code === 'VAL_CONDITIONAL_ORPHAN_ANSWER') {
        hasBranchOrphan = true;
        reasonCodes.push(
          makeReason(
            'QC_BRANCH_ORPHAN_ANSWER',
            iss.fieldCode,
            'WARNING',
            'Orphan answer detected on unreached conditional field ' + iss.fieldCode + ' (cleaned in analytical view; raw preserved).'
          )
        );
      } else if (iss.severity === 'ERROR') {
        hasCriticalValidationError = true;
        // Check if a numeric screening item failed bounds -> mark screening failure as well
        var meta = iss.fieldCode ? qIndex.byField[iss.fieldCode] : null;
        if (meta && meta.question.role === 'SCREENING' && (iss.code === 'VAL_NUMERIC_BELOW_MIN' || iss.code === 'VAL_NUMERIC_ABOVE_MAX')) {
          failedScreening = true;
          reasonCodes.push(
            makeReason(
              'QC_SCREENING_OUT_OF_BOUNDS',
              iss.fieldCode,
              'ERROR',
              'Screening numeric value is outside eligible bounds on ' + iss.fieldCode + '.'
            )
          );
        } else {
          reasonCodes.push(
            makeReason(
              'QC_' + iss.code,
              iss.fieldCode,
              'ERROR',
              iss.message
            )
          );
        }
      }
    }

    // 6. Missing value summary & completeness check on reached sections
    var missingMap = (validatedResponse && validatedResponse.missingClassifications) || {};
    var missingSummary = {};
    var reachedOptionalSkippedCount = 0;
    var reachedCoreMissingCount = 0;

    for (i = 0; i < fieldKeys.length; i++) {
      var fCode = fieldKeys[i];
      var mEntry = missingMap[fCode];
      if (mEntry) {
        missingSummary[mEntry.code] = (missingSummary[mEntry.code] || 0) + 1;
        if (reachedSet[qIndex.byField[fCode].sectionId]) {
          reachedOptionalSkippedCount++;
          if (qIndex.byField[fCode].question.role === 'CORE_ITEM') {
            reachedCoreMissingCount++;
          }
        }
      }
    }

    if (reachedOptionalSkippedCount > 0 && !failedConsent && !failedScreening && !hasCriticalValidationError) {
      reasonCodes.push(
        makeReason(
          'QC_PARTIAL_OPTIONAL_SKIP',
          null,
          'INFO',
          'Response has ' + reachedOptionalSkippedCount + ' missing/skipped item(s) on reached section(s).'
        )
      );
    }

    // 7. Build cleanAnswers (orphans strictly null; rawAnswers preserved untouched)
    var cleanAnswers = {};
    for (i = 0; i < fieldKeys.length; i++) {
      var k = fieldKeys[i];
      cleanAnswers[k] = reachedSet[qIndex.byField[k].sectionId] ? normalized[k] : null;
    }

    // 8. Determine mutually exclusive QC status (deterministic priority order)
    var qcStatus;
    if (isStageContaminated) {
      qcStatus = QC_STATUS.STAGE_CONTAMINATION;
    } else if (isExactDuplicate) {
      qcStatus = QC_STATUS.DUPLICATE_EXACT;
    } else if (isPilotExcluded) {
      qcStatus = QC_STATUS.PILOT_EXCLUDED;
    } else if (failedConsent) {
      qcStatus = QC_STATUS.INELIGIBLE_NO_CONSENT;
    } else if (failedScreening) {
      qcStatus = QC_STATUS.INELIGIBLE_SCREENING;
    } else if (hasCriticalValidationError) {
      qcStatus = QC_STATUS.INVALID_RESPONSE;
    } else if (isSoftDuplicate) {
      qcStatus = QC_STATUS.POSSIBLE_DUPLICATE_REVIEW;
    } else if (hasExclusiveConflict || hasBranchOrphan) {
      qcStatus = QC_STATUS.REVIEW_CONFLICT;
    } else if (reachedOptionalSkippedCount > 0) {
      qcStatus = QC_STATUS.VALID_PARTIAL;
    } else {
      qcStatus = QC_STATUS.VALID_COMPLETE;
      reasonCodes.push(
        makeReason('QC_ALL_CHECKS_PASSED', null, 'INFO', 'All schema, branch, and completeness checks passed.')
      );
    }

    var eligibleForAnalysis = qcStatus === QC_STATUS.VALID_COMPLETE || qcStatus === QC_STATUS.VALID_PARTIAL;

    return {
      responseId: responseId,
      autoRid: dedupAssessment ? dedupAssessment.autoRid : null,
      autoSessionId: dedupAssessment ? dedupAssessment.autoSessionId : null,
      stage: stage,
      qcStatus: qcStatus,
      eligibleForAnalysis: eligibleForAnalysis,
      isComplete: qcStatus === QC_STATUS.VALID_COMPLETE,
      hasExclusiveConflict: hasExclusiveConflict,
      hasBranchOrphan: hasBranchOrphan,
      reachedCoreMissingCount: reachedCoreMissingCount,
      missingSummary: missingSummary,
      reasonCodes: reasonCodes,
      rawAnswers: validatedResponse ? validatedResponse.rawAnswers : {},
      cleanAnswers: cleanAnswers,
      missingClassifications: missingMap
    };
  }

  /**
   * Runs QC across a batch of validated responses and duplicate assessments, generating a QC summary.
   */
  function evaluateBatch(schema, validatedResponses, dedupAssessments, options) {
    var list = Array.isArray(validatedResponses) ? validatedResponses : [];
    var dedupList = Array.isArray(dedupAssessments) ? dedupAssessments : [];
    var results = [];

    var statusCounts = {};
    var reasonCodeCounts = {};
    var missingCodeCounts = {};
    var stageCounts = {};
    var eligibleCount = 0;

    for (var i = 0; i < list.length; i++) {
      var res = evaluateResponse(schema, list[i], dedupList[i] || null, options);
      results.push(res);

      statusCounts[res.qcStatus] = (statusCounts[res.qcStatus] || 0) + 1;
      stageCounts[res.stage] = (stageCounts[res.stage] || 0) + 1;
      if (res.eligibleForAnalysis) eligibleCount++;

      for (var r = 0; r < res.reasonCodes.length; r++) {
        var rc = res.reasonCodes[r].code;
        reasonCodeCounts[rc] = (reasonCodeCounts[rc] || 0) + 1;
      }

      var mKeys = Object.keys(res.missingSummary);
      for (var m = 0; m < mKeys.length; m++) {
        missingCodeCounts[mKeys[m]] = (missingCodeCounts[mKeys[m]] || 0) + res.missingSummary[mKeys[m]];
      }
    }

    var total = list.length;
    var eligibilityRate = total > 0 ? Math.round((eligibleCount / total) * 10000) / 100 : 0;

    return {
      summary: {
        totalResponses: total,
        eligibleForAnalysisCount: eligibleCount,
        ineligibleOrExcludedCount: total - eligibleCount,
        eligibilityRatePercent: eligibilityRate,
        statusCounts: statusCounts,
        stageCounts: stageCounts,
        reasonCodeCounts: reasonCodeCounts,
        missingCodeCounts: missingCodeCounts
      },
      results: results
    };
  }

  return {
    QC_STATUS: QC_STATUS,
    evaluateResponse: evaluateResponse,
    evaluateBatch: evaluateBatch
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAQualityControl;
}
