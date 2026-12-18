/**
 * src/core/dedup/dedup_engine.gs — Duplicate Detection Engine
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * Responsibilities:
 * - Technical response ID exact deduplication (Layer 1 — always enabled)
 * - Deterministic response identification (AUTO_RID & AUTO_SESSION_ID)
 * - Optional pattern comparison (Layer 2/3 — DISABLED BY DEFAULT for privacy hardening)
 * - Soft-flag mechanism (POSSIBLE_DUPLICATE_REVIEW) & manual review recommendation
 *
 * SECURITY & PRIVACY NOTICE (Phase 03A Hardening):
 * - FNV-1a is a fast, non-cryptographic 32-bit hash. It is NOT an anonymization mechanism
 *   and provides NO cryptographic protection against collision or re-identification attacks.
 * - Response pattern matching is DISABLED BY DEFAULT (`enablePatternMatching: false`) until
 *   study-specific privacy risks are formally evaluated and opt-in is explicitly configured.
 * - Automatic deletion of responses based on answer similarity is STRICTLY PROHIBITED.
 */

var RSADedupEngine = (function () {
  'use strict';

  /**
   * Pure-JS deterministic FNV-1a 32-bit hash returning 8-character uppercase hex.
   * Used strictly for anonymous pattern comparison and deterministic session IDs (not cryptographic).
   */
  function fnv1aHex(input) {
    var str = String(input || '');
    var hash = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    var hex = hash.toString(16).toUpperCase();
    while (hex.length < 8) {
      hex = '0' + hex;
    }
    return hex;
  }

  function padZero(num, width) {
    var s = String(num);
    while (s.length < width) s = '0' + s;
    return s;
  }

  /**
   * Generates deterministic response identifiers (AUTO_RID & AUTO_SESSION_ID).
   */
  function generateDeterministicIds(stage, sequenceNumber, responseId, timestamp) {
    var stg = (stage === 'MAIN' || stage === 'PILOT') ? stage : 'PILOT';
    var seq = typeof sequenceNumber === 'number' && sequenceNumber >= 1 ? Math.floor(sequenceNumber) : 1;
    var autoRid = 'RID-' + stg + '-' + padZero(seq, 4);
    var sessionSeed = stg + '|' + String(responseId || '') + '|' + String(timestamp || '');
    var autoSessionId = 'SES-' + stg + '-' + fnv1aHex(sessionSeed);
    return {
      autoRid: autoRid,
      autoSessionId: autoSessionId
    };
  }

  /**
   * Canonicalizes a field answer value for anonymous comparison.
   */
  function canonicalizeValue(val) {
    if (val === undefined || val === null) return '';
    if (Array.isArray(val)) {
      var sorted = val.map(function (v) { return String(v).trim().toLowerCase(); }).sort();
      return sorted.join('|');
    }
    return String(val).trim().toLowerCase();
  }

  /**
   * Computes an anonymous pattern fingerprint hash over configured fingerprintFields.
   * Never returns or stores raw answer values.
   */
  function computeAnonymousPattern(answers, fingerprintFields) {
    var fields = Array.isArray(fingerprintFields) ? fingerprintFields.slice().sort() : [];
    var nonEmptyCount = 0;
    var fieldHashes = {};
    var parts = [];

    for (var i = 0; i < fields.length; i++) {
      var fc = fields[i];
      var canon = canonicalizeValue(answers ? answers[fc] : undefined);
      if (canon.length > 0) {
        nonEmptyCount++;
      }
      var fHash = fnv1aHex(fc + '=' + canon);
      fieldHashes[fc] = fHash;
      parts.push(fc + ':' + fHash);
    }

    return {
      patternHash: nonEmptyCount > 0 ? fnv1aHex(parts.join(';')) : null,
      fieldHashes: fieldHashes,
      nonEmptyFieldCount: nonEmptyCount,
      totalFingerprintFields: fields.length
    };
  }

  /**
   * Computes anonymous pattern similarity ratio (0.0 to 1.0) using hashed field vectors only.
   */
  function computePatternSimilarity(patternA, patternB) {
    if (!patternA || !patternB || patternA.nonEmptyFieldCount === 0 || patternB.nonEmptyFieldCount === 0) {
      return 0;
    }
    var keys = Object.keys(patternA.fieldHashes);
    if (keys.length === 0) return 0;
    var matches = 0;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (patternA.fieldHashes[k] === patternB.fieldHashes[k]) {
        matches++;
      }
    }
    return matches / keys.length;
  }

  function parseTimestampMs(ts) {
    if (!ts) return null;
    var ms = Date.parse(ts);
    return isNaN(ms) ? null : ms;
  }

  /**
   * Runs technical exact deduplication and privacy-preserving soft-flag candidate detection
   * across a batch of responses.
   *
   * NEVER deletes responses automatically based on answer similarity.
   */
  function analyzeDuplicates(schema, responses, options) {
    var opts = options || {};
    var dedupCfg = (schema && schema.duplicateDetection) || {};

    // Hard guardrail: refuse any attempt to enable auto-deletion
    if (opts.autoDeleteSoftDuplicates === true || dedupCfg.autoDeleteSoftDuplicates === true) {
      throw new Error('SECURITY_POLICY_VIOLATION: Automatic deletion of soft-duplicate responses is strictly prohibited.');
    }

    var enablePatternMatching = opts.enablePatternMatching === true || dedupCfg.enablePatternMatching === true;
    var softWindowMinutes = typeof opts.softWindowMinutes === 'number'
      ? opts.softWindowMinutes
      : (typeof dedupCfg.softWindowMinutes === 'number' ? dedupCfg.softWindowMinutes : 3);
    var similarityThreshold = typeof opts.similarityThreshold === 'number' ? opts.similarityThreshold : 1.0;
    var fingerprintFields = enablePatternMatching
      ? (Array.isArray(opts.fingerprintFields)
        ? opts.fingerprintFields
        : (Array.isArray(dedupCfg.fingerprintFields) ? dedupCfg.fingerprintFields : []))
      : [];
    var defaultStage = opts.stage || (schema && schema.stages && schema.stages.defaultStage) || 'PILOT';

    var list = Array.isArray(responses) ? responses : [];
    var seenResponseIds = {};
    var stageSequence = { PILOT: 0, MAIN: 0 };
    var acceptedPrimitives = []; // Previous non-exact-duplicate records for soft comparison
    var assessments = [];

    var exactDuplicateCount = 0;
    var softDuplicateCandidateCount = 0;
    var uniqueCount = 0;

    for (var i = 0; i < list.length; i++) {
      var rec = list[i] || {};
      var stage = rec.stage || defaultStage;
      var responseId = rec.responseId ? String(rec.responseId) : ('MISSING_ID_' + i);
      var timestamp = rec.timestamp || null;
      var tsMs = parseTimestampMs(timestamp);
      var answers = rec.answers || rec.rawAnswers || {};

      // Layer 1: Exact technical response ID deduplication
      if (Object.prototype.hasOwnProperty.call(seenResponseIds, responseId)) {
        exactDuplicateCount++;
        assessments.push({
          responseId: responseId,
          stage: stage,
          autoRid: seenResponseIds[responseId].autoRid,
          autoSessionId: seenResponseIds[responseId].autoSessionId,
          status: 'EXACT_DUPLICATE_ID',
          isExactDuplicate: true,
          isSoftDuplicateCandidate: false,
          softFlag: false,
          matchedPrimaryResponseId: responseId,
          timeDiffMinutes: 0,
          similarityScore: 1.0,
          patternHash: seenResponseIds[responseId].patternHash,
          reasonCode: 'DEDUP_EXACT_RESPONSE_ID',
          recommendedAction: 'SKIP_TECHNICAL_REINGEST',
          autoDeleted: false
        });
        continue;
      }

      // Deterministic ID assignment per stage (isolated sequences for PILOT vs MAIN)
      stageSequence[stage] = (stageSequence[stage] || 0) + 1;
      var ids = generateDeterministicIds(stage, stageSequence[stage], responseId, timestamp);
      var pattern = computeAnonymousPattern(answers, fingerprintFields);

      seenResponseIds[responseId] = {
        autoRid: ids.autoRid,
        autoSessionId: ids.autoSessionId,
        patternHash: pattern.patternHash
      };

      // Layer 2/3: Optional pattern comparison within time window (same stage only, disabled by default)
      var matchedPrimary = null;
      var matchedTimeDiff = null;
      var matchedSim = 0;

      if (enablePatternMatching && pattern.patternHash !== null && pattern.nonEmptyFieldCount >= 2) {
        for (var p = 0; p < acceptedPrimitives.length; p++) {
          var prev = acceptedPrimitives[p];
          if (prev.stage !== stage) continue; // Strict PILOT/MAIN isolation

          var sim = computePatternSimilarity(pattern, prev.pattern);
          if (sim >= similarityThreshold) {
            var withinWindow = false;
            var diffMin = null;
            if (tsMs !== null && prev.tsMs !== null) {
              diffMin = Math.abs(tsMs - prev.tsMs) / 60000;
              withinWindow = diffMin <= softWindowMinutes;
            }
            if (withinWindow) {
              matchedPrimary = prev.responseId;
              matchedTimeDiff = Math.round(diffMin * 100) / 100;
              matchedSim = Math.round(sim * 1000) / 1000;
              break;
            }
          }
        }
      }

      acceptedPrimitives.push({
        responseId: responseId,
        stage: stage,
        tsMs: tsMs,
        pattern: pattern
      });

      if (matchedPrimary !== null) {
        softDuplicateCandidateCount++;
        assessments.push({
          responseId: responseId,
          stage: stage,
          autoRid: ids.autoRid,
          autoSessionId: ids.autoSessionId,
          status: 'POSSIBLE_DUPLICATE_REVIEW',
          isExactDuplicate: false,
          isSoftDuplicateCandidate: true,
          softFlag: true,
          matchedPrimaryResponseId: matchedPrimary,
          timeDiffMinutes: matchedTimeDiff,
          similarityScore: matchedSim,
          patternHash: pattern.patternHash,
          reasonCode: 'DEDUP_SOFT_PATTERN_WINDOW',
          recommendedAction: 'MANUAL_REVIEW_REQUIRED',
          autoDeleted: false
        });
      } else {
        uniqueCount++;
        assessments.push({
          responseId: responseId,
          stage: stage,
          autoRid: ids.autoRid,
          autoSessionId: ids.autoSessionId,
          status: 'UNIQUE',
          isExactDuplicate: false,
          isSoftDuplicateCandidate: false,
          softFlag: false,
          matchedPrimaryResponseId: null,
          timeDiffMinutes: null,
          similarityScore: 0,
          patternHash: pattern.patternHash,
          reasonCode: 'DEDUP_UNIQUE',
          recommendedAction: 'NONE',
          autoDeleted: false
        });
      }
    }

    return {
      totalEvaluated: list.length,
      uniqueCount: uniqueCount,
      exactDuplicateCount: exactDuplicateCount,
      softDuplicateCandidateCount: softDuplicateCandidateCount,
      patternMatchingEnabled: enablePatternMatching,
      autoDeletedCount: 0,
      assessments: assessments
    };
  }

  return {
    fnv1aHex: fnv1aHex,
    generateDeterministicIds: generateDeterministicIds,
    computeAnonymousPattern: computeAnonymousPattern,
    computePatternSimilarity: computePatternSimilarity,
    analyzeDuplicates: analyzeDuplicates
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSADedupEngine;
}
