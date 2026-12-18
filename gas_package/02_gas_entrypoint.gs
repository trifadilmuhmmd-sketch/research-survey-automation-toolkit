/**
 * src/gas_entrypoint.gs — Fast-Track MVP v0.1.0 Google Apps Script Entrypoints
 * Pure JavaScript (GAS V8). Exposes top-level functions for the Apps Script Editor:
 *   - setupPilotSurvey(localeOrSchema)
 *   - syncPilotResponses(batchSize, localeOrSchema)
 *   - runPilotQC(localeOrSchema)
 *   - syncAndQCPilot(batchSize, localeOrSchema)
 *   - runPilotAudit(localeOrSchema)
 *
 * SECURITY & PRIVACY:
 * - Always defaults to PILOT stage (isolated from MAIN).
 * - Never logs raw respondent answer values (sanitized metadata only).
 * - Pattern matching deduplication remains DISABLED BY DEFAULT.
 */

/* global RSAOrchestrator, RSASyncEngine, RSAQCIntegration, RSAConfig, RSALocaleAdapter,
          FormApp, SpreadsheetApp, PropertiesService, LockService, Utilities, Logger,
          getSyntheticLiveSchema */

function resolvePilotSchema_(localeOrSchema) {
  if (localeOrSchema && typeof localeOrSchema === 'object') {
    return localeOrSchema;
  }
  var loc = localeOrSchema === 'id' ? 'id' : 'en';
  if (typeof getSyntheticLiveSchema === 'function') {
    return getSyntheticLiveSchema(loc);
  }
  throw new Error('MVP_SCHEMA_MISSING: Provide a SurveySchema v1.0 object or load 03_live_pilot_test_data.gs.');
}

function logSafeEvent_(eventName, details) {
  var safe = RSAConfig.sanitizeLogPayload(Object.assign({ event: eventName }, details || {}));
  if (typeof Logger !== 'undefined' && typeof Logger.log === 'function') {
    Logger.log(JSON.stringify(safe));
  }
  return safe;
}

/**
 * 1. SETUP: Idempotently creates unpublished PILOT Google Form + 15-Tab Spreadsheet.
 * @param {string|Object} [localeOrSchema='en'] - 'en', 'id', or custom SurveySchema v1.0 object.
 */
function setupPilotSurvey(localeOrSchema) {
  var schema = resolvePilotSchema_(localeOrSchema);
  var locale = (schema.metadata && schema.metadata.defaultLocale) || 'en';
  var result = RSAOrchestrator.buildSurveyEnvironment({
    schema: schema,
    stage: 'PILOT',
    locale: locale,
    formApp: FormApp,
    spreadsheetApp: SpreadsheetApp,
    scriptProperties: PropertiesService.getScriptProperties(),
    lockService: LockService,
    utilities: Utilities
  });

  logSafeEvent_('MVP_SETUP_PILOT', {
    stage: 'PILOT',
    status: result.ok ? 'READY' : 'FAILED',
    count: result.ok ? result.sheetsResult.tabCount : 0
  });

  return {
    ok: result.ok,
    stage: 'PILOT',
    formId: result.formId || null,
    spreadsheetId: result.spreadsheetId || null,
    reusedForm: Boolean(result.reusedForm),
    reusedSpreadsheet: Boolean(result.reusedSpreadsheet),
    formulaErrors: result.sheetsResult ? result.sheetsResult.formulaErrorScan.errorCount : null,
    note: 'Form created UNPUBLISHED with acceptingResponses=false and collectEmail=false.'
  };
}

/**
 * 2. SYNC: Incrementally syncs Form responses into append-only RAW, REGISTRY, and SCREEN_LOG.
 * @param {number} [batchSize=200]
 * @param {string|Object} [localeOrSchema='en']
 */
function syncPilotResponses(batchSize, localeOrSchema) {
  var schema = resolvePilotSchema_(localeOrSchema);
  var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
  var props = PropertiesService.getScriptProperties();
  var formId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'FORM_ID'));
  var ssId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'SPREADSHEET_ID'));

  if (!formId || !ssId) {
    throw new Error('MVP_NOT_INITIALIZED: Run setupPilotSurvey() first.');
  }

  var lockOut = RSAOrchestrator.withScriptLock(LockService, 10000, function () {
    return RSASyncEngine.syncFormResponses({
      schema: schema,
      form: FormApp.openById(formId),
      spreadsheet: SpreadsheetApp.openById(ssId),
      stage: 'PILOT',
      batchSize: typeof batchSize === 'number' && batchSize > 0 ? batchSize : 200,
      scriptProperties: props,
      spreadsheetApp: SpreadsheetApp,
      utilities: Utilities
    });
  });

  if (!lockOut.acquired) {
    logSafeEvent_('MVP_SYNC_LOCKED', { stage: 'PILOT', status: lockOut.code });
    return { ok: false, code: lockOut.code, message: lockOut.message };
  }

  var syncRes = lockOut.result;
  logSafeEvent_('MVP_SYNC_PILOT', {
    stage: 'PILOT',
    status: syncRes.ok ? 'SYNCED' : 'INTEGRITY_ERROR',
    count: syncRes.ingestedCount
  });
  return syncRes;
}

/**
 * 3. QC: Runs Data Validation, Deduplication (pattern matching OFF), QC & Stats over RAW.
 * @param {string|Object} [localeOrSchema='en']
 */
function runPilotQC(localeOrSchema) {
  var schema = resolvePilotSchema_(localeOrSchema);
  var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
  var props = PropertiesService.getScriptProperties();
  var ssId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'SPREADSHEET_ID'));

  if (!ssId) {
    throw new Error('MVP_NOT_INITIALIZED: Run setupPilotSurvey() first.');
  }

  var lockOut = RSAOrchestrator.withScriptLock(LockService, 10000, function () {
    return RSAQCIntegration.runQCOnSpreadsheet({
      schema: schema,
      spreadsheet: SpreadsheetApp.openById(ssId),
      stage: 'PILOT',
      enablePatternMatching: false,
      allowPilotAnalysis: false,
      utilities: Utilities
    });
  });

  if (!lockOut.acquired) {
    return { ok: false, code: lockOut.code, message: lockOut.message };
  }

  logSafeEvent_('MVP_QC_PILOT', {
    stage: 'PILOT',
    status: lockOut.result.ok ? 'OK' : 'ERROR',
    count: lockOut.result.rawCountPreserved
  });
  return lockOut.result;
}

/**
 * 4. COMBINED VERTICAL SLICE: Lock-guarded Sync + Automatic QC in one call.
 * @param {number} [batchSize=200]
 * @param {string|Object} [localeOrSchema='en']
 */
function syncAndQCPilot(batchSize, localeOrSchema) {
  var schema = resolvePilotSchema_(localeOrSchema);
  var result = RSAOrchestrator.runSyncAndQC({
    schema: schema,
    stage: 'PILOT',
    batchSize: typeof batchSize === 'number' && batchSize > 0 ? batchSize : 200,
    enablePatternMatching: false,
    allowPilotAnalysis: false,
    formApp: FormApp,
    spreadsheetApp: SpreadsheetApp,
    scriptProperties: PropertiesService.getScriptProperties(),
    lockService: LockService,
    utilities: Utilities
  });

  logSafeEvent_('MVP_SYNC_AND_QC', {
    stage: 'PILOT',
    status: result.ok ? 'COMPLETED' : 'FAILED',
    count: result.sync ? result.sync.ingestedCount : 0
  });
  return result;
}

/**
 * 5. AUDIT: Non-destructive integrity, formula error, privacy, and checkpoint verification.
 * Never reads or logs respondent answer values.
 * @param {string|Object} [localeOrSchema='en']
 */
function runPilotAudit(localeOrSchema) {
  var schema = resolvePilotSchema_(localeOrSchema);
  var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
  var props = PropertiesService.getScriptProperties();
  var formId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'FORM_ID'));
  var ssId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'SPREADSHEET_ID'));

  if (!formId || !ssId) {
    return { ok: false, code: 'AUDIT_NOT_INITIALIZED', message: 'Run setupPilotSurvey() first.' };
  }

  var form = FormApp.openById(formId);
  var ss = SpreadsheetApp.openById(ssId);
  var integrity = RSASyncEngine.verifySyncIntegrity(ss, 'PILOT');
  var formulaScan = RSALocaleAdapter.scanSpreadsheetForFormulaErrors(ss);

  var privacyChecks = {
    collectsEmail: typeof form.collectsEmail === 'function' ? form.collectsEmail() : null,
    isQuiz: typeof form.isQuiz === 'function' ? form.isQuiz() : null,
    acceptingResponses: typeof form.isAcceptingResponses === 'function' ? form.isAcceptingResponses() : null
  };

  var checkpoints = {
    orchState: RSAOrchestrator.getState(props, nsPrefix, 'PILOT', RSAConfig),
    lastSyncAt: props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'LAST_SYNC_AT')),
    lastSyncCount: props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'LAST_SYNC_COUNT')),
    ridSeq: props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'RID_SEQ'))
  };

  var auditOk = integrity.valid && formulaScan.clean && privacyChecks.collectsEmail === false && privacyChecks.isQuiz === false;

  logSafeEvent_('MVP_AUDIT_PILOT', {
    stage: 'PILOT',
    status: auditOk ? 'PASS' : 'ATTENTION_REQUIRED',
    count: integrity.rawCount
  });

  return {
    ok: auditOk,
    stage: 'PILOT',
    formId: formId,
    spreadsheetId: ssId,
    integrity: integrity,
    formulaErrorScan: formulaScan,
    privacyChecks: privacyChecks,
    checkpoints: checkpoints
  };
}
