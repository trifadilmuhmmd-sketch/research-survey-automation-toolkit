/**
 * src/core/pipeline_orchestrator.gs — Offline Core Engine Pipeline Orchestrator
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * Orchestrates the Phase 02B Core Engine pipeline end-to-end:
 *   Config Validation -> Schema Validation -> Data Validation -> Duplicate Detection ->
 *   Quality Control -> Statistical Preparation -> Sanitized Audit Logging
 *
 * Strictly offline & independent: makes ZERO live calls to Google Forms or Google Sheets.
 */

var RSAPipeline = (function () {
  'use strict';

  function resolveModule(globalObj, name, nodePath) {
    if (globalObj && globalObj[name]) return globalObj[name];
    if (typeof require === 'function' && nodePath) return require(nodePath);
    throw new Error('Required Core Engine module not loaded: ' + name);
  }

  /**
   * Executes the full offline Core Engine pipeline on a synthetic/local batch.
   */
  function runCorePipeline(params) {
    var p = params || {};
    var g = typeof globalThis !== 'undefined' ? globalThis : (typeof this !== 'undefined' ? this : {});

    var ConfigEngine = p.configEngine || resolveModule(g, 'RSAConfig', './config/config_engine.gs');
    var SchemaValidator = p.schemaValidator || resolveModule(g, 'RSASchemaValidator', './schema/schema_validator.gs');
    var DataValidator = p.dataValidator || resolveModule(g, 'RSADataValidator', './validation/data_validator.gs');
    var DedupEngine = p.dedupEngine || resolveModule(g, 'RSADedupEngine', './dedup/dedup_engine.gs');
    var QCEngine = p.qcEngine || resolveModule(g, 'RSAQualityControl', './qc/qc_engine.gs');
    var StatsEngine = p.statsEngine || resolveModule(g, 'RSAStatsEngine', './stats/stats_engine.gs');
    var logger = p.logger || (typeof Logger !== 'undefined' ? Logger : null);

    var auditLog = [];
    function emitSafeLog(eventName, metadata) {
      var sanitized = ConfigEngine.sanitizeLogPayload(
        Object.assign({ event: eventName }, metadata || {})
      );
      auditLog.push(sanitized);
      if (logger && typeof logger.log === 'function') {
        logger.log(JSON.stringify(sanitized));
      }
    }

    // 1. Validate Configuration
    var config = p.config || ConfigEngine.getDefaultConfig();
    var configValidation = ConfigEngine.validateConfig(config);
    emitSafeLog('CONFIG_VALIDATED', {
      stage: config.stage,
      status: configValidation.valid ? 'VALID' : 'INVALID',
      count: configValidation.errors.length
    });
    if (!configValidation.valid) {
      return {
        ok: false,
        failedStage: 'CONFIG_VALIDATION',
        configValidation: configValidation,
        auditLog: auditLog
      };
    }

    // 2. Validate Schema
    var schema = p.schema;
    var schemaValidation = SchemaValidator.validateSchema(schema, p.jsonSchemaContract || null);
    emitSafeLog('SCHEMA_VALIDATED', {
      stage: config.stage,
      status: schemaValidation.valid ? 'VALID' : 'INVALID',
      count: schemaValidation.errors.length
    });
    if (!schemaValidation.valid) {
      return {
        ok: false,
        failedStage: 'SCHEMA_VALIDATION',
        configValidation: configValidation,
        schemaValidation: schemaValidation,
        auditLog: auditLog
      };
    }

    // 3. Validate Responses (rawAnswers preserved untouched)
    var responses = Array.isArray(p.responses) ? p.responses : [];
    var validationBatch = DataValidator.validateBatch(schema, responses, { stage: config.stage });
    emitSafeLog('DATA_VALIDATED', {
      stage: config.stage,
      count: validationBatch.total,
      status: validationBatch.invalidCount === 0 ? 'ALL_VALID' : 'HAS_INVALID'
    });

    // 4. Duplicate Detection (never auto-deletes)
    var dedupBatch = DedupEngine.analyzeDuplicates(schema, responses, {
      stage: config.stage,
      similarityThreshold: p.similarityThreshold
    });
    emitSafeLog('DEDUP_COMPLETED', {
      stage: config.stage,
      count: dedupBatch.softDuplicateCandidateCount,
      status: dedupBatch.exactDuplicateCount > 0 ? 'HAS_EXACT_DUP' : 'OK'
    });

    // 5. Quality Control
    var qcBatch = QCEngine.evaluateBatch(
      schema,
      validationBatch.results,
      dedupBatch.assessments,
      {
        expectedStage: p.enforceExpectedStage ? config.stage : null,
        allowPilotAnalysis: Boolean(p.allowPilotAnalysis)
      }
    );
    emitSafeLog('QC_COMPLETED', {
      stage: config.stage,
      count: qcBatch.summary.eligibleForAnalysisCount,
      status: 'COMPLETED'
    });

    // 6. Statistical Preparation
    var codebook = StatsEngine.generateCodebook(schema);
    var wide = StatsEngine.toWideFormat(schema, qcBatch.results, { eligibleOnly: Boolean(p.eligibleOnlyStats) });
    var longFmt = StatsEngine.toLongFormat(schema, qcBatch.results, { eligibleOnly: Boolean(p.eligibleOnlyStats) });
    var descriptiveStats = StatsEngine.computeDescriptiveStats(schema, qcBatch.results, {
      eligibleOnly: p.eligibleOnlyStats !== false
    });
    emitSafeLog('STATS_PREPARED', {
      stage: config.stage,
      count: descriptiveStats.sampleSizeAnalyzed,
      status: 'COMPLETED'
    });

    return {
      ok: true,
      configValidation: configValidation,
      schemaValidation: schemaValidation,
      validation: validationBatch,
      deduplication: dedupBatch,
      qc: qcBatch,
      stats: {
        codebook: codebook,
        wide: wide,
        long: longFmt,
        descriptive: descriptiveStats
      },
      auditLog: auditLog
    };
  }

  return {
    runCorePipeline: runCorePipeline
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAPipeline;
}
