/**
 * src/core/sync/orchestrator.gs — Crash-Safe Orchestration & State Machine (Phase 03A)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js offline mock runtime.
 *
 * Responsibilities:
 * - LockService coordination (prevents concurrent corruption; guaranteed releaseLock in finally)
 * - Idempotent build operations (prevents duplicate Forms & Spreadsheets via ScriptProperties)
 * - Explicit state machine & build/sync checkpoints
 * - Partial failure recovery & bounded retry mechanism
 * - PILOT / MAIN stage isolation & stage mismatch protection
 *
 * PLATFORM TRANSACTION NOTICE:
 * Google Apps Script and Google Sheets do NOT provide multi-sheet ACID transactions.
 * This orchestrator does NOT claim atomic transactions; instead it achieves crash safety via
 * LockService serialization, append-only RAW writes, idempotent reconciliation, and
 * post-write verified checkpoints.
 */

var RSAOrchestrator = (function () {
  'use strict';

  var STATES = Object.freeze({
    IDLE: 'IDLE',
    VALIDATING: 'VALIDATING',
    BUILDING_FORM: 'BUILDING_FORM',
    BUILDING_SHEETS: 'BUILDING_SHEETS',
    READY: 'READY',
    SYNCING: 'SYNCING',
    QC_PROCESSING: 'QC_PROCESSING',
    COMPLETED: 'COMPLETED',
    FAILED_RECOVERABLE: 'FAILED_RECOVERABLE'
  });

  var TRANSACTION_MODEL_DISCLAIMER = 'NON_ATOMIC_COMPENSATING_RECOVERY: GAS/Sheets lack ACID transactions; safety relies on LockService, append-only RAW, reconciliation, and verified checkpoints.';

  function resolveDep(globalName, nodePath) {
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName];
    if (typeof require === 'function' && nodePath) return require(nodePath);
    return null;
  }

  /**
   * Executes an operation with a bounded retry limit.
   */
  function executeWithRetry(fn, options) {
    var opts = options || {};
    var maxRetries = typeof opts.maxRetries === 'number' && opts.maxRetries >= 0 ? Math.floor(opts.maxRetries) : 2;
    var lastError = null;
    var attempts = 0;

    while (attempts <= maxRetries) {
      attempts++;
      try {
        return { ok: true, attempts: attempts, value: fn(attempts) };
      } catch (err) {
        lastError = err;
        if (opts.utilities && typeof opts.utilities.sleep === 'function' && attempts <= maxRetries) {
          opts.utilities.sleep(100 * attempts);
        }
      }
    }
    return { ok: false, attempts: attempts, error: lastError };
  }

  /**
   * Acquires ScriptLock, executes fn, and guarantees releaseLock() in finally.
   */
  function withScriptLock(lockService, timeoutMs, fn) {
    if (!lockService || typeof lockService.getScriptLock !== 'function') {
      return { acquired: true, result: fn() };
    }
    var lock = lockService.getScriptLock();
    var acquired = lock.tryLock(timeoutMs || 10000);
    if (!acquired) {
      return {
        acquired: false,
        code: 'ORCH_LOCK_CONTENTION',
        message: 'Could not acquire ScriptLock; another execution is active.'
      };
    }
    try {
      return { acquired: true, result: fn() };
    } finally {
      lock.releaseLock();
    }
  }

  function setState(scriptProperties, nsPrefix, stage, stateName, ConfigEngine) {
    if (scriptProperties && ConfigEngine) {
      scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ORCH_STATE'), stateName);
    }
  }

  function getState(scriptProperties, nsPrefix, stage, ConfigEngine) {
    if (scriptProperties && ConfigEngine) {
      return scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ORCH_STATE')) || STATES.IDLE;
    }
    return STATES.IDLE;
  }

  /**
   * Idempotently builds Form + 15-Tab Spreadsheet for a given stage (PILOT or MAIN),
   * preventing duplicate asset creation on repeated invocations.
   */
  function buildSurveyEnvironment(params) {
    var p = params || {};
    var schema = p.schema;
    var stage = p.stage || (schema && schema.stages && schema.stages.defaultStage) || 'PILOT';
    var nsPrefix = (schema && schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';

    var ConfigEngine = p.configEngine || resolveDep('RSAConfig', '../config/config_engine.gs');
    var SchemaValidator = p.schemaValidator || resolveDep('RSASchemaValidator', '../schema/schema_validator.gs');
    var FormsBuilder = p.formsBuilder || resolveDep('RSAFormsBuilder', '../forms/forms_builder.gs');
    var SheetsBuilder = p.sheetsBuilder || resolveDep('RSASheetsBuilder', '../sheets/sheets_builder.gs');

    var lockOut = withScriptLock(p.lockService, p.lockTimeoutMs || 10000, function () {
      if (!ConfigEngine.isValidStage(stage)) {
        throw new Error('ORCH_INVALID_STAGE: ' + String(stage));
      }

      setState(p.scriptProperties, nsPrefix, stage, STATES.VALIDATING, ConfigEngine);
      var schemaRes = SchemaValidator.validateBusinessRules(schema);
      if (!schemaRes.valid) {
        setState(p.scriptProperties, nsPrefix, stage, STATES.FAILED_RECOVERABLE, ConfigEngine);
        return { ok: false, state: STATES.FAILED_RECOVERABLE, errors: schemaRes.errors };
      }

      var formIdKey = ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'FORM_ID');
      var ssIdKey = ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'SPREADSHEET_ID');
      var existingFormId = p.scriptProperties ? p.scriptProperties.getProperty(formIdKey) : null;
      var existingSsId = p.scriptProperties ? p.scriptProperties.getProperty(ssIdKey) : null;

      var formResult = null;
      var reusedForm = false;
      setState(p.scriptProperties, nsPrefix, stage, STATES.BUILDING_FORM, ConfigEngine);
      if (existingFormId) {
        var existingForm = p.formApp.openById(existingFormId);
        reusedForm = true;
        var mapStr = p.scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ITEM_ID_MAP'));
        var typeStr = p.scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ITEM_TYPE_MAP'));
        formResult = {
          formId: existingFormId,
          form: existingForm,
          itemIdToFieldCode: mapStr ? JSON.parse(mapStr) : {},
          itemIdToType: typeStr ? JSON.parse(typeStr) : {},
          itemMapRows: []
        };
      } else {
        var fRetry = executeWithRetry(function () {
          return FormsBuilder.buildForm(schema, {
            stage: stage,
            locale: p.locale,
            formApp: p.formApp,
            scriptProperties: p.scriptProperties
          });
        }, { maxRetries: p.maxRetries !== undefined ? p.maxRetries : 1, utilities: p.utilities });

        if (!fRetry.ok) {
          setState(p.scriptProperties, nsPrefix, stage, STATES.FAILED_RECOVERABLE, ConfigEngine);
          throw fRetry.error;
        }
        formResult = fRetry.value;
      }

      var sheetsResult = null;
      var reusedSpreadsheet = Boolean(existingSsId);
      setState(p.scriptProperties, nsPrefix, stage, STATES.BUILDING_SHEETS, ConfigEngine);
      var sRetry = executeWithRetry(function () {
        return SheetsBuilder.buildSpreadsheet(schema, {
          stage: stage,
          locale: p.locale,
          spreadsheetId: existingSsId || undefined,
          spreadsheetApp: p.spreadsheetApp,
          scriptProperties: p.scriptProperties,
          itemMapRows: formResult.itemMapRows,
          utilities: p.utilities
        });
      }, { maxRetries: p.maxRetries !== undefined ? p.maxRetries : 1, utilities: p.utilities });

      if (!sRetry.ok) {
        setState(p.scriptProperties, nsPrefix, stage, STATES.FAILED_RECOVERABLE, ConfigEngine);
        throw sRetry.error;
      }
      sheetsResult = sRetry.value;

      setState(p.scriptProperties, nsPrefix, stage, STATES.READY, ConfigEngine);

      return {
        ok: true,
        state: STATES.READY,
        stage: stage,
        formId: formResult.formId,
        spreadsheetId: sheetsResult.spreadsheetId,
        reusedForm: reusedForm,
        reusedSpreadsheet: reusedSpreadsheet,
        formResult: formResult,
        sheetsResult: sheetsResult,
        transactionModel: TRANSACTION_MODEL_DISCLAIMER
      };
    });

    if (!lockOut.acquired) {
      return { ok: false, code: lockOut.code, message: lockOut.message };
    }
    return lockOut.result;
  }

  /**
   * Executes lock-guarded, crash-recoverable Sync + Automatic QC pipeline.
   */
  function runSyncAndQC(params) {
    var p = params || {};
    var schema = p.schema;
    var stage = p.stage || (schema && schema.stages && schema.stages.defaultStage) || 'PILOT';
    var nsPrefix = (schema && schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';

    var ConfigEngine = p.configEngine || resolveDep('RSAConfig', '../config/config_engine.gs');
    var SyncEngine = p.syncEngine || resolveDep('RSASyncEngine', './sync_engine.gs');
    var QCIntegration = p.qcIntegration || resolveDep('RSAQCIntegration', './qc_integration.gs');

    var lockOut = withScriptLock(p.lockService, p.lockTimeoutMs || 10000, function () {
      var formId = p.formId || (p.scriptProperties && p.scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'FORM_ID')));
      var ssId = p.spreadsheetId || (p.scriptProperties && p.scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'SPREADSHEET_ID')));

      if (!formId || !ssId) {
        return { ok: false, code: 'ORCH_ASSETS_NOT_BUILT', message: 'Form or Spreadsheet ID missing for stage ' + stage + '.' };
      }

      var form = p.form || p.formApp.openById(formId);
      var spreadsheet = p.spreadsheet || p.spreadsheetApp.openById(ssId);

      setState(p.scriptProperties, nsPrefix, stage, STATES.SYNCING, ConfigEngine);
      var syncRetry = executeWithRetry(function () {
        return SyncEngine.syncFormResponses({
          schema: schema,
          form: form,
          spreadsheet: spreadsheet,
          stage: stage,
          batchSize: p.batchSize,
          scriptProperties: p.scriptProperties,
          spreadsheetApp: p.spreadsheetApp,
          utilities: p.utilities
        });
      }, { maxRetries: p.maxRetries !== undefined ? p.maxRetries : 1, utilities: p.utilities });

      if (!syncRetry.ok) {
        setState(p.scriptProperties, nsPrefix, stage, STATES.FAILED_RECOVERABLE, ConfigEngine);
        return {
          ok: false,
          state: STATES.FAILED_RECOVERABLE,
          attempts: syncRetry.attempts,
          errorMessage: syncRetry.error && syncRetry.error.message ? syncRetry.error.message : String(syncRetry.error)
        };
      }

      var syncRes = syncRetry.value;
      if (!syncRes.ok) {
        setState(p.scriptProperties, nsPrefix, stage, STATES.FAILED_RECOVERABLE, ConfigEngine);
        return { ok: false, state: STATES.FAILED_RECOVERABLE, sync: syncRes };
      }

      setState(p.scriptProperties, nsPrefix, stage, STATES.QC_PROCESSING, ConfigEngine);
      var qcRes = QCIntegration.runQCOnSpreadsheet({
        schema: schema,
        spreadsheet: spreadsheet,
        stage: stage,
        enablePatternMatching: p.enablePatternMatching === true,
        allowPilotAnalysis: Boolean(p.allowPilotAnalysis),
        utilities: p.utilities,
        onBeforeQC: p.onBeforeQC
      });

      var finalState = qcRes.ok ? STATES.COMPLETED : STATES.FAILED_RECOVERABLE;
      setState(p.scriptProperties, nsPrefix, stage, finalState, ConfigEngine);

      return {
        ok: qcRes.ok,
        state: finalState,
        stage: stage,
        syncAttempts: syncRetry.attempts,
        sync: syncRes,
        qc: qcRes,
        transactionModel: TRANSACTION_MODEL_DISCLAIMER
      };
    });

    if (!lockOut.acquired) {
      return { ok: false, code: lockOut.code, message: lockOut.message };
    }
    return lockOut.result;
  }

  return {
    STATES: STATES,
    TRANSACTION_MODEL_DISCLAIMER: TRANSACTION_MODEL_DISCLAIMER,
    executeWithRetry: executeWithRetry,
    withScriptLock: withScriptLock,
    getState: getState,
    buildSurveyEnvironment: buildSurveyEnvironment,
    runSyncAndQC: runSyncAndQC
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAOrchestrator;
}
