/**
 * src/live_pilot_runner.gs (bundled as gas_package/04_live_pilot_runner.gs)
 * Phase 03B — Controlled Live Pilot EN Runner (Sandbox PILOT Assets Only)
 *
 * Responsibilities:
 * - Verifies PILOT-only sandbox assets (RSA_PILOT_FORM_ID, RSA_PILOT_SPREADSHEET_ID, CONFIG.STAGE === 'PILOT')
 * - Separately verifies Form publication status (isPublished) and response acceptance (isAcceptingResponses)
 * - NEVER opens public access (never calls setPublished(true) or setAcceptingResponses(true))
 * - Submits the 5 existing synthetic EN test cases via Form.createResponse().submit()
 *   -> If submission is blocked (unpublished/closed/policy/API error), STOPS immediately and reports the exact cause
 * - Runs Sync -> Second Sync (verifies exact technical deduplication) -> QC -> Integrity Audit -> Formula-Injection Check
 * - Never logs raw respondent answer values
 */

/* global FormApp, SpreadsheetApp, PropertiesService, Logger,
          RSAConfig, RSASyncEngine, RSALocaleAdapter,
          getSyntheticLiveSchema, getSyntheticLiveTestCases,
          syncPilotResponses, runPilotQC, runPilotAudit */

function readConfigValue_(spreadsheet, targetKey) {
  var cfg = spreadsheet.getSheetByName('CONFIG');
  if (!cfg || cfg.getLastRow() < 2) return null;
  var vals = cfg.getRange(2, 1, cfg.getLastRow() - 1, 2).getValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]) === targetKey) return String(vals[i][1]);
  }
  return null;
}

function inspectFormAccessStatus_(form) {
  var isPublished = 'API_UNAVAILABLE';
  var isAcceptingResponses = 'API_UNAVAILABLE';
  var collectsEmail = 'API_UNAVAILABLE';
  var isQuiz = 'API_UNAVAILABLE';

  try {
    if (typeof form.isPublished === 'function') isPublished = form.isPublished();
  } catch (e1) {
    isPublished = 'ERROR:' + e1.message;
  }
  try {
    if (typeof form.isAcceptingResponses === 'function') isAcceptingResponses = form.isAcceptingResponses();
  } catch (e2) {
    isAcceptingResponses = 'ERROR:' + e2.message;
  }
  try {
    if (typeof form.collectsEmail === 'function') collectsEmail = form.collectsEmail();
  } catch (e3) {
    collectsEmail = 'ERROR:' + e3.message;
  }
  try {
    if (typeof form.isQuiz === 'function') isQuiz = form.isQuiz();
  } catch (e4) {
    isQuiz = 'ERROR:' + e4.message;
  }

  return {
    isPublished: isPublished,
    isAcceptingResponses: isAcceptingResponses,
    collectsEmail: collectsEmail,
    isQuiz: isQuiz
  };
}

function createTypedItemResponse_(item, itemType, value) {
  if (value === undefined || value === null || value === '') return null;
  if (itemType === 'MULTIPLE_CHOICE') {
    return item.asMultipleChoiceItem().createResponse(String(value));
  }
  if (itemType === 'CHECKBOX') {
    var arr = Array.isArray(value) ? value.map(String) : [String(value)];
    return item.asCheckboxItem().createResponse(arr);
  }
  if (itemType === 'SCALE') {
    return item.asScaleItem().createResponse(Number(value));
  }
  if (itemType === 'TEXT') {
    return item.asTextItem().createResponse(String(value));
  }
  if (itemType === 'PARAGRAPH_TEXT') {
    return item.asParagraphTextItem().createResponse(String(value));
  }
  if (itemType === 'LIST') {
    return item.asListItem().createResponse(String(value));
  }
  if (itemType === 'DATE') {
    var dt = value instanceof Date ? value : new Date(String(value));
    return item.asDateItem().createResponse(dt);
  }
  return null;
}

function buildItemLookup_(form) {
  var items = form.getItems();
  var byId = {};
  for (var i = 0; i < items.length; i++) {
    byId[String(items[i].getId())] = items[i];
  }
  return byId;
}

function logPilotRunnerSafe_(eventName, status, count, reasonCode) {
  var payload = RSAConfig.sanitizeLogPayload({
    event: eventName,
    stage: 'PILOT',
    status: status,
    count: count,
    reasonCode: reasonCode || ''
  });
  if (typeof Logger !== 'undefined' && typeof Logger.log === 'function') {
    Logger.log(JSON.stringify(payload));
  }
  return payload;
}

/**
 * Verifies PILOT-only sandbox bindings and returns { ok, form, spreadsheet, ... }.
 */
function loadVerifiedPilotAssets_() {
  var schema = getSyntheticLiveSchema('en');
  var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
  var props = PropertiesService.getScriptProperties();

  var formId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'FORM_ID'));
  var ssId = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'SPREADSHEET_ID'));
  var itemMapJson = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'ITEM_ID_MAP'));
  var itemTypeJson = props.getProperty(RSAConfig.buildNamespacedKey(nsPrefix, 'PILOT', 'ITEM_TYPE_MAP'));

  if (!formId || !ssId || !itemMapJson) {
    return {
      ok: false,
      blocked: true,
      blockedReason: 'PILOT_ASSETS_NOT_INITIALIZED',
      message: 'Missing RSA_PILOT_FORM_ID, RSA_PILOT_SPREADSHEET_ID, or RSA_PILOT_ITEM_ID_MAP. Run setupPilotSurvey("en") first.'
    };
  }

  var form = FormApp.openById(formId);
  var ss = SpreadsheetApp.openById(ssId);
  var sheetStage = readConfigValue_(ss, 'STAGE');
  if (sheetStage !== 'PILOT') {
    return {
      ok: false,
      blocked: true,
      blockedReason: 'NON_PILOT_SPREADSHEET_REJECTED',
      message: 'Safety block: target spreadsheet CONFIG.STAGE is "' + String(sheetStage) + '", expected "PILOT".'
    };
  }

  return {
    ok: true,
    schema: schema,
    formId: formId,
    spreadsheetId: ssId,
    form: form,
    spreadsheet: ss,
    itemIdToFieldCode: JSON.parse(itemMapJson),
    itemIdToType: itemTypeJson ? JSON.parse(itemTypeJson) : {}
  };
}

/**
 * Executes Sync -> Duplicate-Resync Verification -> QC -> Integrity & Formula Audit
 * on whatever responses are currently stored in the sandbox PILOT Form.
 */
function runLivePilotSyncQcAuditEN() {
  var assets = loadVerifiedPilotAssets_();
  if (!assets.ok) {
    logPilotRunnerSafe_('LIVE_PILOT_BLOCKED', 'BLOCKED', 0, assets.blockedReason);
    return assets;
  }

  var formStatus = inspectFormAccessStatus_(assets.form);

  // 1. Primary Sync
  var sync1 = syncPilotResponses(200, 'en');
  if (!sync1 || !sync1.ok) {
    logPilotRunnerSafe_('LIVE_PILOT_SYNC1_FAIL', 'ERROR', 0, 'SYNC_FAILED');
    return { ok: false, step: 'SYNC_1', formStatus: formStatus, sync1: sync1 };
  }

  // 2. Deduplication Verification: immediate 2nd Sync MUST ingest 0 new rows and skip all existing IDs
  var rawCountAfterSync1 = assets.spreadsheet.getSheetByName('RAW').getLastRow() - 1;
  var sync2 = syncPilotResponses(200, 'en');
  var rawCountAfterSync2 = assets.spreadsheet.getSheetByName('RAW').getLastRow() - 1;
  var dedupVerified = Boolean(
    sync2 &&
    sync2.ok &&
    sync2.ingestedCount === 0 &&
    rawCountAfterSync2 === rawCountAfterSync1 &&
    sync2.skippedDuplicateCount >= rawCountAfterSync1
  );

  // 3. Quality Control
  var qc = runPilotQC('en');

  // 4. Integrity, Formula Error & Privacy Audit
  var audit = runPilotAudit('en');
  var rawFormulas = assets.spreadsheet.getSheetByName('RAW').getDataRange().getFormulas();
  var executedFormulaCount = 0;
  for (var r = 1; r < rawFormulas.length; r++) {
    for (var c = 0; c < rawFormulas[r].length; c++) {
      if (rawFormulas[r][c]) executedFormulaCount++;
    }
  }

  var allPassed = Boolean(
    sync1.ok &&
    dedupVerified &&
    qc && qc.ok &&
    audit && audit.ok &&
    executedFormulaCount === 0
  );

  logPilotRunnerSafe_('LIVE_PILOT_VERIFY_DONE', allPassed ? 'PASS' : 'ATTENTION', rawCountAfterSync2, dedupVerified ? 'DEDUP_OK' : 'DEDUP_FAIL');

  return {
    ok: allPassed,
    stage: 'PILOT',
    formStatus: formStatus,
    sync1: {
      ok: sync1.ok,
      ingestedCount: sync1.ingestedCount,
      skippedDuplicateCount: sync1.skippedDuplicateCount,
      checkpointUpdated: sync1.checkpointUpdated
    },
    deduplicationCheck: {
      verified: dedupVerified,
      secondSyncIngested: sync2 ? sync2.ingestedCount : null,
      secondSyncSkippedDuplicates: sync2 ? sync2.skippedDuplicateCount : null,
      rawCountStable: rawCountAfterSync1 === rawCountAfterSync2,
      rawRowCount: rawCountAfterSync2
    },
    qcSummary: qc ? qc.qcSummary : null,
    dedupPatternMatchingEnabled: qc && qc.dedupSummary ? qc.dedupSummary.patternMatchingEnabled : null,
    formulaInjectionNeutralized: executedFormulaCount === 0,
    audit: audit
  };
}

/**
 * Main Phase 03B Live Pilot Runner (EN Synthetic Cases).
 * - Checks PILOT isolation & Form publication/acceptance status separately.
 * - NEVER opens public access.
 * - Attempts synthetic EN submission via Form.createResponse().submit().
 * - If blocked, STOPS immediately and reports the exact cause.
 * - Otherwise runs Sync -> Dedup Verification -> QC -> Integrity Audit.
 */
function runLivePilotEN() {
  var assets = loadVerifiedPilotAssets_();
  if (!assets.ok) {
    logPilotRunnerSafe_('LIVE_PILOT_BLOCKED', 'BLOCKED', 0, assets.blockedReason);
    return assets;
  }

  var form = assets.form;
  var formStatus = inspectFormAccessStatus_(form);

  // Separate explicit check of publication & response acceptance WITHOUT opening public access
  if (formStatus.isPublished === false || formStatus.isAcceptingResponses === false) {
    var reasonParts = [];
    if (formStatus.isPublished === false) reasonParts.push('FORM_UNPUBLISHED');
    if (formStatus.isAcceptingResponses === false) reasonParts.push('FORM_NOT_ACCEPTING_RESPONSES');
    var blockReason = reasonParts.join('+');

    logPilotRunnerSafe_('LIVE_PILOT_SUBMISSION_BLOCKED', 'BLOCKED', 0, blockReason);
    return {
      ok: false,
      blocked: true,
      blockedReason: blockReason,
      stage: 'PILOT',
      formId: assets.formId,
      spreadsheetId: assets.spreadsheetId,
      formStatus: formStatus,
      publicAccessChanged: false,
      message: 'Synthetic submission stopped safely: sandbox PILOT form is not accepting responses or is unpublished. Public access was NOT opened.'
    };
  }

  if (typeof form.createResponse !== 'function') {
    logPilotRunnerSafe_('LIVE_PILOT_SUBMISSION_BLOCKED', 'BLOCKED', 0, 'CREATE_RESPONSE_API_UNAVAILABLE');
    return {
      ok: false,
      blocked: true,
      blockedReason: 'CREATE_RESPONSE_API_UNAVAILABLE',
      stage: 'PILOT',
      formStatus: formStatus,
      publicAccessChanged: false,
      message: 'Form.createResponse() is unavailable in this runtime.'
    };
  }

  // Build reverse fieldCode -> itemId lookup
  var fieldCodeToItemId = {};
  var mapKeys = Object.keys(assets.itemIdToFieldCode);
  for (var k = 0; k < mapKeys.length; k++) {
    fieldCodeToItemId[assets.itemIdToFieldCode[mapKeys[k]]] = mapKeys[k];
  }

  var itemById = buildItemLookup_(form);
  var enCases = getSyntheticLiveTestCases('en').cases;
  var submittedCaseIds = [];

  for (var i = 0; i < enCases.length; i++) {
    var tc = enCases[i];
    try {
      var formResp = form.createResponse();
      var ansKeys = Object.keys(tc.answers || {});
      for (var a = 0; a < ansKeys.length; a++) {
        var fc = ansKeys[a];
        var itemId = fieldCodeToItemId[fc];
        if (!itemId || !itemById[itemId]) continue;
        var itemType = assets.itemIdToType[itemId] || String(itemById[itemId].getType());
        var itemResp = createTypedItemResponse_(itemById[itemId], itemType, tc.answers[fc]);
        if (itemResp) {
          formResp.withItemResponse(itemResp);
        }
      }
      formResp.submit();
      submittedCaseIds.push(tc.caseId);
    } catch (submitErr) {
      logPilotRunnerSafe_('LIVE_PILOT_SUBMISSION_BLOCKED', 'BLOCKED', submittedCaseIds.length, 'FORM_SUBMIT_REJECTED');
      return {
        ok: false,
        blocked: true,
        blockedReason: 'FORM_SUBMIT_REJECTED',
        failedCaseId: tc.caseId,
        submittedBeforeBlock: submittedCaseIds.length,
        stage: 'PILOT',
        formStatus: formStatus,
        publicAccessChanged: false,
        errorMessage: submitErr && submitErr.message ? submitErr.message : String(submitErr),
        message: 'Stopped immediately because synthetic form submission was blocked by Google Forms API.'
      };
    }
  }

  logPilotRunnerSafe_('LIVE_PILOT_SUBMITTED', 'OK', submittedCaseIds.length, 'SYNTHETIC_EN_SUBMITTED');

  var verification = runLivePilotSyncQcAuditEN();
  return Object.assign({
    blocked: false,
    publicAccessChanged: false,
    submittedCaseCount: submittedCaseIds.length,
    submittedCaseIds: submittedCaseIds
  }, verification);
}
