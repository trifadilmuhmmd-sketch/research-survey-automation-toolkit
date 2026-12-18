/**
 * src/core/sync/sync_engine.gs — Form-to-Sheet Synchronization & Recovery Engine (Phase 03A)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js offline mock runtime.
 *
 * Responsibilities:
 * - Pre-write validation (1:1 Item ID & type parity, header integrity, stage match)
 * - Append-only RAW storage (never overwrites or deletes RAW rows)
 * - Exact technical responseId deduplication & deterministic AUTO_RID / AUTO_SESSION_ID
 * - RAW -> REGISTRY -> SCREEN_LOG reconciliation for crash recovery
 * - Post-write 1:1 integrity verification
 * - Safe checkpoint updates (ONLY after post-write integrity verification passes)
 * - Batch & incremental synchronization
 * - Formula injection protection on all ingested respondent text
 */

var RSASyncEngine = (function () {
  'use strict';

  function resolveDep(globalName, nodePath) {
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName];
    if (typeof require === 'function' && nodePath) return require(nodePath);
    return null;
  }

  function readSheetRowsAsObjects(sheet) {
    if (!sheet || sheet.getLastRow() < 2) return [];
    var values = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
    var headers = values[0];
    var out = [];
    for (var r = 1; r < values.length; r++) {
      var obj = {};
      for (var c = 0; c < headers.length; c++) {
        obj[String(headers[c])] = values[r][c];
      }
      out.push(obj);
    }
    return out;
  }

  function readConfigStage(spreadsheet) {
    var cfgSheet = spreadsheet.getSheetByName('CONFIG');
    if (!cfgSheet || cfgSheet.getLastRow() < 2) return null;
    var vals = cfgSheet.getRange(2, 1, cfgSheet.getLastRow() - 1, 2).getValues();
    for (var i = 0; i < vals.length; i++) {
      if (String(vals[i][0]) === 'STAGE') return String(vals[i][1]);
    }
    return null;
  }

  /**
   * Pre-write validation: verifies tab presence, headers, stage parity, and Item ID / Type parity.
   */
  function validatePreWrite(schema, form, spreadsheet, itemIdToFieldCode, itemIdToType, stage, deps) {
    var errors = [];
    var SheetsBuilder = deps.sheetsBuilder;
    var headerDefs = SheetsBuilder.buildTabHeaderDefinitions(schema);

    var requiredTabs = ['RAW', 'REGISTRY', 'SCREEN_LOG', 'CONFIG'];
    for (var i = 0; i < requiredTabs.length; i++) {
      var tabName = requiredTabs[i];
      var sh = spreadsheet.getSheetByName(tabName);
      if (!sh) {
        errors.push({ code: 'SYNC_TAB_MISSING', message: 'Required tab missing: ' + tabName });
      } else {
        var hCheck = SheetsBuilder.verifySheetHeaders(sh, headerDefs[tabName]);
        if (!hCheck.valid) {
          errors.push({ code: 'SYNC_HEADER_ERROR', message: hCheck.message });
        }
      }
    }

    // Stage mismatch protection
    var sheetStage = readConfigStage(spreadsheet);
    if (sheetStage && sheetStage !== stage) {
      errors.push({
        code: 'SYNC_STAGE_MISMATCH',
        message: 'Spreadsheet CONFIG stage "' + sheetStage + '" does not match active stage "' + stage + '".'
      });
    }

    // 1:1 Item ID & Type parity between Form items and ITEM_MAP
    if (form && typeof form.getItems === 'function') {
      var items = form.getItems();
      var nonBreakCount = 0;
      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        var itType = String(it.getType());
        if (itType === 'PAGE_BREAK') continue;
        nonBreakCount++;
        var idStr = String(it.getId());
        if (!itemIdToFieldCode || !Object.prototype.hasOwnProperty.call(itemIdToFieldCode, idStr)) {
          errors.push({ code: 'SYNC_UNMAPPED_ITEM_ID', message: 'Form item ID ' + idStr + ' is missing from itemIdToFieldCode map.' });
        } else if (itemIdToType && itemIdToType[idStr] && itemIdToType[idStr] !== itType) {
          errors.push({
            code: 'SYNC_ITEM_TYPE_MISMATCH',
            message: 'Item type mismatch for ' + itemIdToFieldCode[idStr] + ': expected ' + itemIdToType[idStr] + ', got ' + itType + '.'
          });
        }
      }
      var mappedCount = itemIdToFieldCode ? Object.keys(itemIdToFieldCode).length : 0;
      if (nonBreakCount !== mappedCount) {
        errors.push({
          code: 'SYNC_ITEM_COUNT_MISMATCH',
          message: 'Form has ' + nonBreakCount + ' question items but item map has ' + mappedCount + '.'
        });
      }
    }

    return { valid: errors.length === 0, errors: errors };
  }

  /**
   * Reconciles partial writes: ensures every row in RAW has matching entries in REGISTRY and SCREEN_LOG
   * without ever duplicating RAW rows or regenerating AUTO_RIDs.
   */
  function reconcileRawToRegistryAndScreenLog(spreadsheet, stage, nowUtc) {
    var rawSheet = spreadsheet.getSheetByName('RAW');
    var regSheet = spreadsheet.getSheetByName('REGISTRY');
    var scrSheet = spreadsheet.getSheetByName('SCREEN_LOG');

    var rawRows = readSheetRowsAsObjects(rawSheet);
    var regRows = readSheetRowsAsObjects(regSheet);
    var scrRows = readSheetRowsAsObjects(scrSheet);

    var regByRespId = {};
    var scrByRespId = {};
    var i;
    for (i = 0; i < regRows.length; i++) regByRespId[String(regRows[i].FORM_RESPONSE_ID)] = true;
    for (i = 0; i < scrRows.length; i++) scrByRespId[String(scrRows[i].FORM_RESPONSE_ID)] = true;

    var repairedRegistryCount = 0;
    var repairedScreenLogCount = 0;

    for (i = 0; i < rawRows.length; i++) {
      var r = rawRows[i];
      var respId = String(r.FORM_RESPONSE_ID || '');
      if (!respId) continue;

      if (!regByRespId[respId]) {
        regSheet.appendRow([
          r.AUTO_RID,
          r.AUTO_SESSION_ID,
          respId,
          r.STAGE || stage,
          r.SUBMITTED_AT_UTC || '',
          'RECOVERED_FROM_RAW',
          'PENDING_QC',
          'FALSE'
        ]);
        regByRespId[respId] = true;
        repairedRegistryCount++;
      }

      if (!scrByRespId[respId]) {
        scrSheet.appendRow([
          respId,
          r.AUTO_RID,
          r.STAGE || stage,
          '',
          '',
          'PENDING',
          'PENDING',
          nowUtc
        ]);
        scrByRespId[respId] = true;
        repairedScreenLogCount++;
      }
    }

    return {
      repairedRegistryCount: repairedRegistryCount,
      repairedScreenLogCount: repairedScreenLogCount
    };
  }

  /**
   * Post-write integrity verification: confirms 1:1 parity across RAW <-> REGISTRY <-> SCREEN_LOG
   * and zero duplicate FORM_RESPONSE_IDs or AUTO_RIDs.
   */
  function verifySyncIntegrity(spreadsheet, expectedStage) {
    var rawRows = readSheetRowsAsObjects(spreadsheet.getSheetByName('RAW'));
    var regRows = readSheetRowsAsObjects(spreadsheet.getSheetByName('REGISTRY'));
    var scrRows = readSheetRowsAsObjects(spreadsheet.getSheetByName('SCREEN_LOG'));

    var errors = [];
    if (rawRows.length !== regRows.length) {
      errors.push({ code: 'INT_RAW_REGISTRY_COUNT', message: 'RAW (' + rawRows.length + ') != REGISTRY (' + regRows.length + ').' });
    }
    if (rawRows.length !== scrRows.length) {
      errors.push({ code: 'INT_RAW_SCREENLOG_COUNT', message: 'RAW (' + rawRows.length + ') != SCREEN_LOG (' + scrRows.length + ').' });
    }

    var rawIds = {};
    var rawRids = {};
    var regMap = {};
    var scrMap = {};
    var i;

    for (i = 0; i < regRows.length; i++) {
      regMap[String(regRows[i].FORM_RESPONSE_ID)] = regRows[i];
    }
    for (i = 0; i < scrRows.length; i++) {
      scrMap[String(scrRows[i].FORM_RESPONSE_ID)] = scrRows[i];
    }

    for (i = 0; i < rawRows.length; i++) {
      var r = rawRows[i];
      var rid = String(r.FORM_RESPONSE_ID || '');
      var autoRid = String(r.AUTO_RID || '');
      if (!rid) {
        errors.push({ code: 'INT_MISSING_RESPONSE_ID', message: 'Blank FORM_RESPONSE_ID in RAW row ' + (i + 2) });
        continue;
      }
      if (rawIds[rid]) {
        errors.push({ code: 'INT_DUPLICATE_RESPONSE_ID', message: 'Duplicate FORM_RESPONSE_ID in RAW: ' + rid });
      }
      rawIds[rid] = true;

      if (rawRids[autoRid]) {
        errors.push({ code: 'INT_DUPLICATE_AUTO_RID', message: 'Duplicate AUTO_RID collision in RAW: ' + autoRid });
      }
      rawRids[autoRid] = true;

      if (expectedStage && String(r.STAGE) !== expectedStage) {
        errors.push({ code: 'INT_STAGE_CONTAMINATION', message: 'Stage mismatch in RAW for ' + rid });
      }

      var regMatch = regMap[rid];
      if (!regMatch) {
        errors.push({ code: 'INT_MISSING_IN_REGISTRY', message: 'Response missing in REGISTRY: ' + rid });
      } else if (String(regMatch.AUTO_RID) !== autoRid || String(regMatch.AUTO_SESSION_ID) !== String(r.AUTO_SESSION_ID)) {
        errors.push({ code: 'INT_REGISTRY_ID_MISMATCH', message: 'AUTO_RID/SESSION mismatch between RAW and REGISTRY for ' + rid });
      }

      var scrMatch = scrMap[rid];
      if (!scrMatch) {
        errors.push({ code: 'INT_MISSING_IN_SCREENLOG', message: 'Response missing in SCREEN_LOG: ' + rid });
      } else if (String(scrMatch.AUTO_RID) !== autoRid) {
        errors.push({ code: 'INT_SCREENLOG_ID_MISMATCH', message: 'AUTO_RID mismatch between RAW and SCREEN_LOG for ' + rid });
      }
    }

    return {
      valid: errors.length === 0,
      rawCount: rawRows.length,
      registryCount: regRows.length,
      screenLogCount: scrRows.length,
      errors: errors
    };
  }

  function extractNextSequence(rawRows, regRows, scriptProperties, seqKey) {
    var maxSeq = 0;
    if (scriptProperties && seqKey) {
      var stored = parseInt(scriptProperties.getProperty(seqKey) || '0', 10);
      if (!isNaN(stored) && stored > maxSeq) maxSeq = stored;
    }
    var rx = /^RID-(?:PILOT|MAIN)-([0-9]+)$/;
    var all = rawRows.concat(regRows);
    for (var i = 0; i < all.length; i++) {
      var m = rx.exec(String(all[i].AUTO_RID || ''));
      if (m) {
        var num = parseInt(m[1], 10);
        if (num > maxSeq) maxSeq = num;
      }
    }
    return maxSeq;
  }

  /**
   * Executes incremental, crash-recoverable Form-to-Sheet synchronization.
   */
  function syncFormResponses(params) {
    var p = params || {};
    var schema = p.schema;
    var form = p.form;
    var spreadsheet = p.spreadsheet;
    var stage = p.stage || (schema && schema.stages && schema.stages.defaultStage) || 'PILOT';
    var batchSize = typeof p.batchSize === 'number' && p.batchSize > 0 ? p.batchSize : 500;

    var ConfigEngine = p.configEngine || resolveDep('RSAConfig', '../config/config_engine.gs');
    var SheetsBuilder = p.sheetsBuilder || resolveDep('RSASheetsBuilder', '../sheets/sheets_builder.gs');
    var LocaleAdapter = p.localeAdapter || resolveDep('RSALocaleAdapter', '../sheets/locale_adapter.gs');
    var DedupEngine = p.dedupEngine || resolveDep('RSADedupEngine', '../dedup/dedup_engine.gs');
    var SpreadsheetAppApi = p.spreadsheetApp || (typeof SpreadsheetApp !== 'undefined' ? SpreadsheetApp : null);

    var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
    var itemIdToFieldCode = p.itemIdToFieldCode || {};
    var itemIdToType = p.itemIdToType || {};

    if (p.scriptProperties && ConfigEngine && Object.keys(itemIdToFieldCode).length === 0) {
      var rawMap = p.scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ITEM_ID_MAP'));
      if (rawMap) itemIdToFieldCode = JSON.parse(rawMap);
      var rawTypes = p.scriptProperties.getProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ITEM_TYPE_MAP'));
      if (rawTypes) itemIdToType = JSON.parse(rawTypes);
    }

    // 1. Pre-write validation
    var preCheck = validatePreWrite(schema, form, spreadsheet, itemIdToFieldCode, itemIdToType, stage, {
      sheetsBuilder: SheetsBuilder
    });
    if (!preCheck.valid) {
      var preErr = new Error('SYNC_PREWRITE_FAILED: ' + preCheck.errors.map(function (e) { return e.code; }).join(', '));
      preErr.preWriteErrors = preCheck.errors;
      throw preErr;
    }

    var timezone = (schema.metadata && schema.metadata.timezone) || 'UTC';
    var nowUtc = LocaleAdapter.normalizeTimestamp(new Date(), timezone, p.utilities);

    // 2. Reconcile any interrupted prior writes BEFORE ingesting new responses
    var reconciliation = reconcileRawToRegistryAndScreenLog(spreadsheet, stage, nowUtc);

    var rawSheet = spreadsheet.getSheetByName('RAW');
    var regSheet = spreadsheet.getSheetByName('REGISTRY');
    var scrSheet = spreadsheet.getSheetByName('SCREEN_LOG');

    var existingRaw = readSheetRowsAsObjects(rawSheet);
    var existingReg = readSheetRowsAsObjects(regSheet);

    var seenResponseIds = {};
    var usedAutoRids = {};
    var i;
    for (i = 0; i < existingRaw.length; i++) {
      seenResponseIds[String(existingRaw[i].FORM_RESPONSE_ID)] = true;
      usedAutoRids[String(existingRaw[i].AUTO_RID)] = true;
    }
    for (i = 0; i < existingReg.length; i++) {
      usedAutoRids[String(existingReg[i].AUTO_RID)] = true;
    }

    var seqKey = ConfigEngine ? ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'RID_SEQ') : ('RSA_' + stage + '_RID_SEQ');
    var currentSeq = extractNextSequence(existingRaw, existingReg, p.scriptProperties, seqKey);

    // Build ordered fieldCodes list matching RAW headers after metadata columns (7 cols)
    var rawHeaders = SheetsBuilder.buildTabHeaderDefinitions(schema).RAW;
    var fieldCodes = rawHeaders.slice(7);

    // 3. Ingest new responses incrementally (up to batchSize)
    var formResponses = form.getResponses();
    var ingestedCount = 0;
    var skippedDuplicateCount = 0;
    var remainingUnprocessedCount = 0;
    var newlyIngestedIds = [];

    for (i = 0; i < formResponses.length; i++) {
      var fr = formResponses[i];
      var respId = String(fr.getId());
      if (seenResponseIds[respId]) {
        skippedDuplicateCount++;
        continue;
      }

      if (ingestedCount >= batchSize) {
        remainingUnprocessedCount++;
        continue;
      }

      var submittedIso = LocaleAdapter.normalizeTimestamp(fr.getTimestamp(), timezone, p.utilities);

      // Deterministic ID generation with explicit collision avoidance guard
      var ids;
      do {
        currentSeq += 1;
        ids = DedupEngine.generateDeterministicIds(stage, currentSeq, respId, submittedIso);
      } while (usedAutoRids[ids.autoRid]);
      usedAutoRids[ids.autoRid] = true;

      // Map ItemResponses -> fieldCode answers
      var answersByCode = {};
      var itemResponses = fr.getItemResponses();
      for (var j = 0; j < itemResponses.length; j++) {
        var ir = itemResponses[j];
        var itemId = String(ir.getItem().getId());
        var fc = itemIdToFieldCode[itemId];
        if (fc) {
          answersByCode[fc] = ir.getResponse();
        }
      }

      // Build sanitized append-only RAW row (formula injection neutralized!)
      var rawRow = [
        respId,
        ids.autoRid,
        ids.autoSessionId,
        stage,
        submittedIso,
        nowUtc,
        String(schema.metadata.instrumentVersion)
      ];
      for (var f = 0; f < fieldCodes.length; f++) {
        var val = answersByCode[fieldCodes[f]];
        rawRow.push(val === undefined || val === null ? '' : val);
      }

      // Write 1: Append-only RAW
      rawSheet.appendRow(SheetsBuilder.sanitizeRowForSheet(rawRow));

      // Write 2: REGISTRY
      regSheet.appendRow(SheetsBuilder.sanitizeRowForSheet([
        ids.autoRid,
        ids.autoSessionId,
        respId,
        stage,
        submittedIso,
        'SYNCED',
        'PENDING_QC',
        'FALSE'
      ]));

      // Write 3: SCREEN_LOG
      scrSheet.appendRow(SheetsBuilder.sanitizeRowForSheet([
        respId,
        ids.autoRid,
        stage,
        '',
        '',
        'PENDING',
        'PENDING',
        nowUtc
      ]));

      seenResponseIds[respId] = true;
      newlyIngestedIds.push(respId);
      ingestedCount++;
    }

    if (SpreadsheetAppApi && typeof SpreadsheetAppApi.flush === 'function') {
      SpreadsheetAppApi.flush();
    }

    // 4. Post-Write 1:1 Integrity Verification
    var integrity = verifySyncIntegrity(spreadsheet, stage);
    var checkpointUpdated = false;

    // 5. Safe Checkpoint Update (ONLY if post-write integrity verification PASSED!)
    if (integrity.valid && p.scriptProperties && ConfigEngine) {
      p.scriptProperties.setProperty(seqKey, String(currentSeq));
      p.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'LAST_SYNC_AT'), nowUtc);
      p.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'LAST_SYNC_COUNT'), String(integrity.rawCount));
      checkpointUpdated = true;
    }

    return {
      ok: integrity.valid,
      stage: stage,
      totalFormResponses: formResponses.length,
      ingestedCount: ingestedCount,
      skippedDuplicateCount: skippedDuplicateCount,
      remainingUnprocessedCount: remainingUnprocessedCount,
      reconciliation: reconciliation,
      integrity: integrity,
      checkpointUpdated: checkpointUpdated,
      newlyIngestedIds: newlyIngestedIds
    };
  }

  return {
    readSheetRowsAsObjects: readSheetRowsAsObjects,
    validatePreWrite: validatePreWrite,
    reconcileRawToRegistryAndScreenLog: reconcileRawToRegistryAndScreenLog,
    verifySyncIntegrity: verifySyncIntegrity,
    syncFormResponses: syncFormResponses
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSASyncEngine;
}
