/**
 * src/core/config/config_engine.gs — Core Configuration Engine
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * Responsibilities:
 * - Configuration registry (multi-survey / multi-profile registration)
 * - Default configuration & secure default enforcement
 * - Schema version management (SemVer parsing & compatibility checks)
 * - Environment configuration (DEVELOPMENT, TESTING, PRODUCTION)
 * - PILOT and MAIN stage isolation & contamination detection
 * - Internationalization (EN and ID) & locale formula separators
 * - Configuration validation & sanitized logging utilities
 */

var RSAConfig = (function () {
  'use strict';

  var SUPPORTED_SCHEMA_VERSIONS = Object.freeze(['1.0.0']);
  var ALLOWED_STAGES = Object.freeze(['PILOT', 'MAIN']);
  var ALLOWED_ENVIRONMENTS = Object.freeze(['DEVELOPMENT', 'TESTING', 'PRODUCTION']);
  var SUPPORTED_LOCALES = Object.freeze(['en', 'id']);

  var SECURE_PRIVACY_DEFAULTS = Object.freeze({
    collectEmail: false,
    requireLogin: false,
    isQuiz: false,
    shuffleQuestions: false,
    allowResponseEdits: false,
    publishSummary: false,
    startUnpublished: true,
    logRawAnswers: false
  });

  var I18N_BUNDLES = Object.freeze({
    en: Object.freeze({
      submit: 'SUBMIT',
      consentDeclined: 'Thank you for your time.',
      ineligible: 'You do not meet the eligibility criteria for this survey.',
      pilotBanner: 'PILOT STAGE — Excluded from MAIN analysis.',
      mainBanner: 'MAIN STAGE — Active data collection.',
      manualReviewRequired: 'Manual review required; no automatic deletion performed.',
      statusValidComplete: 'Valid (Complete)',
      statusValidPartial: 'Valid (Partial)',
      statusPilotExcluded: 'Pilot (Excluded)',
      statusDuplicateExact: 'Exact Duplicate (ID)',
      statusDuplicateSoft: 'Possible Duplicate (Review)',
      statusIneligible: 'Ineligible',
      statusInvalid: 'Invalid Response',
      statusReviewConflict: 'Review Required (Conflict)'
    }),
    id: Object.freeze({
      submit: 'KIRIM',
      consentDeclined: 'Terima kasih atas waktu Anda.',
      ineligible: 'Anda tidak memenuhi kriteria kelayakan untuk survei ini.',
      pilotBanner: 'TAHAP PILOT — Dikecualikan dari analisis MAIN.',
      mainBanner: 'TAHAP MAIN — Pengumpulan data utama aktif.',
      manualReviewRequired: 'Memerlukan tinjauan manual; tidak ada penghapusan otomatis.',
      statusValidComplete: 'Valid (Lengkap)',
      statusValidPartial: 'Valid (Parsial)',
      statusPilotExcluded: 'Pilot (Dikecualikan)',
      statusDuplicateExact: 'Duplikat Eksak (ID)',
      statusDuplicateSoft: 'Kemungkinan Duplikat (Tinjau)',
      statusIneligible: 'Tidak Memenuhi Syarat',
      statusInvalid: 'Respons Tidak Valid',
      statusReviewConflict: 'Perlu Tinjauan (Konflik)'
    })
  });

  /**
   * Deep clone plain JSON-safe values without external dependencies.
   */
  function deepClone(value) {
    if (value === null || typeof value !== 'object') {
      return value;
    }
    if (Array.isArray(value)) {
      var arrCopy = [];
      for (var i = 0; i < value.length; i++) {
        arrCopy.push(deepClone(value[i]));
      }
      return arrCopy;
    }
    var objCopy = {};
    var keys = Object.keys(value);
    for (var k = 0; k < keys.length; k++) {
      objCopy[keys[k]] = deepClone(value[keys[k]]);
    }
    return objCopy;
  }

  /**
   * Returns the baseline secure default configuration.
   */
  function getDefaultConfig(overrides) {
    var base = {
      schemaVersion: '1.0.0',
      environment: 'DEVELOPMENT',
      offlineOnly: true,
      allowLiveGoogleServices: false,
      locale: 'en',
      timezone: 'UTC',
      formulaSeparator: ',',
      stage: 'PILOT',
      stages: {
        defaultStage: 'PILOT',
        allowedStages: ['PILOT', 'MAIN'],
        propertyNamespacePrefix: 'RSA_',
        excludePilotFromMainQuota: true
      },
      privacyDefaults: deepClone(SECURE_PRIVACY_DEFAULTS),
      duplicateDetection: {
        exactByFormResponseId: true,
        softWindowMinutes: 3,
        autoDeleteSoftDuplicates: false
      },
      logging: {
        level: 'INFO',
        includeAnswerValues: false,
        allowedFields: ['stage', 'fieldCode', 'itemId', 'formResponseId', 'responseId', 'autoRid', 'reasonCode', 'sectionId']
      }
    };

    if (!overrides || typeof overrides !== 'object') {
      return base;
    }

    var merged = deepClone(base);
    var keys = Object.keys(overrides);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (
        overrides[key] !== null &&
        typeof overrides[key] === 'object' &&
        !Array.isArray(overrides[key]) &&
        merged[key] !== null &&
        typeof merged[key] === 'object' &&
        !Array.isArray(merged[key])
      ) {
        var subKeys = Object.keys(overrides[key]);
        for (var j = 0; j < subKeys.length; j++) {
          merged[key][subKeys[j]] = deepClone(overrides[key][subKeys[j]]);
        }
      } else {
        merged[key] = deepClone(overrides[key]);
      }
    }

    if (overrides.locale && !overrides.formulaSeparator) {
      merged.formulaSeparator = getFormulaSeparator(overrides.locale);
    }

    return merged;
  }

  /**
   * Parses a SemVer string (MAJOR.MINOR or MAJOR.MINOR.PATCH).
   */
  function parseSemVer(versionStr) {
    if (typeof versionStr !== 'string') {
      return null;
    }
    var match = /^([0-9]+)\.([0-9]+)(?:\.([0-9]+))?$/.exec(versionStr.trim());
    if (!match) {
      return null;
    }
    return {
      major: parseInt(match[1], 10),
      minor: parseInt(match[2], 10),
      patch: match[3] !== undefined ? parseInt(match[3], 10) : 0,
      raw: versionStr.trim()
    };
  }

  /**
   * Compares two SemVer strings. Returns -1, 0, 1, or null if invalid.
   */
  function compareSemVer(a, b) {
    var pa = parseSemVer(a);
    var pb = parseSemVer(b);
    if (!pa || !pb) {
      return null;
    }
    if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
    if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
    if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
    return 0;
  }

  function isSupportedSchemaVersion(versionStr) {
    return SUPPORTED_SCHEMA_VERSIONS.indexOf(versionStr) !== -1;
  }

  function assertCompatibleSchemaVersion(versionStr) {
    if (!isSupportedSchemaVersion(versionStr)) {
      throw new Error(
        'Unsupported schemaVersion "' + String(versionStr) + '". Supported: ' + SUPPORTED_SCHEMA_VERSIONS.join(', ')
      );
    }
    return true;
  }

  /**
   * Creates an environment configuration object with explicit guardrails.
   */
  function createEnvironmentConfig(envName, options) {
    var normalized = typeof envName === 'string' ? envName.toUpperCase() : '';
    if (ALLOWED_ENVIRONMENTS.indexOf(normalized) === -1) {
      throw new Error('Invalid environment "' + String(envName) + '". Allowed: ' + ALLOWED_ENVIRONMENTS.join(', '));
    }
    var opts = options || {};
    var isOffline = opts.offlineOnly !== undefined ? Boolean(opts.offlineOnly) : (normalized !== 'PRODUCTION');
    return {
      environment: normalized,
      offlineOnly: isOffline,
      allowLiveGoogleServices: isOffline ? false : Boolean(opts.allowLiveGoogleServices),
      strictValidation: opts.strictValidation !== undefined ? Boolean(opts.strictValidation) : true,
      logLevel: opts.logLevel || (normalized === 'PRODUCTION' ? 'WARN' : 'INFO')
    };
  }

  /**
   * Internationalization helpers (EN and ID).
   */
  function getSupportedLocales() {
    return SUPPORTED_LOCALES.slice();
  }

  function getFormulaSeparator(locale) {
    return locale === 'id' ? ';' : ',';
  }

  function getLabel(locale, key, customOverrides) {
    var loc = SUPPORTED_LOCALES.indexOf(locale) !== -1 ? locale : 'en';
    if (customOverrides && typeof customOverrides === 'object' && typeof customOverrides[key] === 'string') {
      return customOverrides[key];
    }
    var bundle = I18N_BUNDLES[loc];
    if (bundle && typeof bundle[key] === 'string') {
      return bundle[key];
    }
    if (I18N_BUNDLES.en && typeof I18N_BUNDLES.en[key] === 'string') {
      return I18N_BUNDLES.en[key];
    }
    return key;
  }

  /**
   * PILOT and MAIN stage isolation utilities.
   */
  function isValidStage(stage) {
    return ALLOWED_STAGES.indexOf(stage) !== -1;
  }

  function buildNamespacedKey(prefix, stage, key) {
    if (typeof prefix !== 'string' || !/^[A-Z0-9]+_$/.test(prefix)) {
      throw new Error('Invalid propertyNamespacePrefix: ' + String(prefix));
    }
    if (!isValidStage(stage)) {
      throw new Error('Invalid stage for namespace key: ' + String(stage));
    }
    if (typeof key !== 'string' || !/^[A-Z0-9_]+$/.test(key)) {
      throw new Error('Invalid property key name: ' + String(key));
    }
    return prefix + stage + '_' + key;
  }

  function assertStageIsolation(expectedStage, recordStage) {
    if (!isValidStage(expectedStage)) {
      return { isolated: false, code: 'CFG_INVALID_EXPECTED_STAGE', message: 'Expected stage is invalid.' };
    }
    if (!isValidStage(recordStage)) {
      return { isolated: false, code: 'CFG_INVALID_RECORD_STAGE', message: 'Record stage is invalid.' };
    }
    if (expectedStage !== recordStage) {
      return {
        isolated: false,
        code: 'CFG_STAGE_CONTAMINATION',
        message: 'Stage contamination detected: expected ' + expectedStage + ' but received ' + recordStage + '.'
      };
    }
    return { isolated: true, code: 'OK', message: 'Stage isolation verified.' };
  }

  function detectStageContamination(records, expectedStage) {
    var contaminated = [];
    if (!Array.isArray(records)) {
      return { hasContamination: false, expectedStage: expectedStage, contaminatedCount: 0, contaminatedIds: [] };
    }
    for (var i = 0; i < records.length; i++) {
      var rec = records[i];
      var recStage = rec && rec.stage ? rec.stage : null;
      if (recStage !== expectedStage) {
        contaminated.push({
          index: i,
          responseId: rec && rec.responseId ? rec.responseId : 'UNKNOWN',
          actualStage: recStage,
          expectedStage: expectedStage
        });
      }
    }
    return {
      hasContamination: contaminated.length > 0,
      expectedStage: expectedStage,
      contaminatedCount: contaminated.length,
      contaminatedRecords: contaminated
    };
  }

  function filterByStage(records, stage) {
    if (!Array.isArray(records) || !isValidStage(stage)) {
      return [];
    }
    var result = [];
    for (var i = 0; i < records.length; i++) {
      if (records[i] && records[i].stage === stage) {
        result.push(records[i]);
      }
    }
    return result;
  }

  /**
   * Enforces immutable secure defaults on a configuration object (returns new object).
   */
  function enforceSecureDefaults(config) {
    var safe = getDefaultConfig(config || {});
    safe.privacyDefaults = deepClone(SECURE_PRIVACY_DEFAULTS);
    safe.stages.defaultStage = 'PILOT';
    safe.stages.excludePilotFromMainQuota = true;
    safe.duplicateDetection.exactByFormResponseId = true;
    safe.duplicateDetection.autoDeleteSoftDuplicates = false;
    safe.logging.includeAnswerValues = false;
    return safe;
  }

  /**
   * Validates a configuration object and returns structured errors and warnings.
   */
  function validateConfig(config) {
    var errors = [];
    var warnings = [];

    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      return {
        valid: false,
        errors: [{ code: 'CFG_NOT_OBJECT', path: '$', message: 'Configuration must be a plain object.' }],
        warnings: []
      };
    }

    if (!isSupportedSchemaVersion(config.schemaVersion)) {
      errors.push({
        code: 'CFG_UNSUPPORTED_SCHEMA_VERSION',
        path: '$.schemaVersion',
        message: 'Unsupported schemaVersion: ' + String(config.schemaVersion)
      });
    }

    if (ALLOWED_ENVIRONMENTS.indexOf(config.environment) === -1) {
      errors.push({
        code: 'CFG_INVALID_ENVIRONMENT',
        path: '$.environment',
        message: 'Environment must be one of: ' + ALLOWED_ENVIRONMENTS.join(', ')
      });
    }

    if (SUPPORTED_LOCALES.indexOf(config.locale) === -1) {
      errors.push({
        code: 'CFG_UNSUPPORTED_LOCALE',
        path: '$.locale',
        message: 'Locale must be one of: ' + SUPPORTED_LOCALES.join(', ')
      });
    }

    if (config.formulaSeparator !== ',' && config.formulaSeparator !== ';') {
      errors.push({
        code: 'CFG_INVALID_FORMULA_SEPARATOR',
        path: '$.formulaSeparator',
        message: 'formulaSeparator must be "," or ";".'
      });
    }

    if (!isValidStage(config.stage)) {
      errors.push({
        code: 'CFG_INVALID_STAGE',
        path: '$.stage',
        message: 'Active stage must be PILOT or MAIN.'
      });
    }

    if (!config.stages || typeof config.stages !== 'object') {
      errors.push({ code: 'CFG_MISSING_STAGES', path: '$.stages', message: 'stages configuration is required.' });
    } else {
      if (config.stages.defaultStage !== 'PILOT') {
        errors.push({
          code: 'CFG_INSECURE_DEFAULT_STAGE',
          path: '$.stages.defaultStage',
          message: 'defaultStage must be "PILOT" to prevent accidental live collection.'
        });
      }
      if (config.stages.excludePilotFromMainQuota !== true) {
        errors.push({
          code: 'CFG_PILOT_ISOLATION_DISABLED',
          path: '$.stages.excludePilotFromMainQuota',
          message: 'excludePilotFromMainQuota must be true.'
        });
      }
      if (typeof config.stages.propertyNamespacePrefix !== 'string' || !/^[A-Z0-9]+_$/.test(config.stages.propertyNamespacePrefix)) {
        errors.push({
          code: 'CFG_INVALID_NAMESPACE_PREFIX',
          path: '$.stages.propertyNamespacePrefix',
          message: 'propertyNamespacePrefix must match ^[A-Z0-9]+_$.'
        });
      }
    }

    var pd = config.privacyDefaults;
    if (!pd || typeof pd !== 'object') {
      errors.push({ code: 'CFG_MISSING_PRIVACY', path: '$.privacyDefaults', message: 'privacyDefaults is required.' });
    } else {
      var requiredPrivacy = [
        ['collectEmail', false],
        ['requireLogin', false],
        ['isQuiz', false],
        ['shuffleQuestions', false],
        ['allowResponseEdits', false],
        ['publishSummary', false],
        ['startUnpublished', true]
      ];
      for (var i = 0; i < requiredPrivacy.length; i++) {
        var key = requiredPrivacy[i][0];
        var expected = requiredPrivacy[i][1];
        if (pd[key] !== expected) {
          errors.push({
            code: 'CFG_PRIVACY_VIOLATION',
            path: '$.privacyDefaults.' + key,
            message: 'privacyDefaults.' + key + ' must be ' + String(expected) + '.'
          });
        }
      }
      if (pd.logRawAnswers === true) {
        errors.push({
          code: 'CFG_LOG_RAW_ANSWERS_FORBIDDEN',
          path: '$.privacyDefaults.logRawAnswers',
          message: 'Logging raw respondent answers is strictly forbidden.'
        });
      }
    }

    var dd = config.duplicateDetection;
    if (dd && typeof dd === 'object') {
      if (dd.exactByFormResponseId !== true) {
        errors.push({
          code: 'CFG_EXACT_DEDUP_REQUIRED',
          path: '$.duplicateDetection.exactByFormResponseId',
          message: 'exactByFormResponseId must be true.'
        });
      }
      if (dd.autoDeleteSoftDuplicates !== false) {
        errors.push({
          code: 'CFG_AUTO_DELETE_FORBIDDEN',
          path: '$.duplicateDetection.autoDeleteSoftDuplicates',
          message: 'autoDeleteSoftDuplicates must be false (manual review only).'
        });
      }
      if (typeof dd.softWindowMinutes !== 'number' || dd.softWindowMinutes < 1 || dd.softWindowMinutes > 60) {
        errors.push({
          code: 'CFG_INVALID_SOFT_WINDOW',
          path: '$.duplicateDetection.softWindowMinutes',
          message: 'softWindowMinutes must be a number between 1 and 60.'
        });
      }
    }

    if (config.logging && config.logging.includeAnswerValues === true) {
      errors.push({
        code: 'CFG_LOG_ANSWER_LEAK_RISK',
        path: '$.logging.includeAnswerValues',
        message: 'logging.includeAnswerValues must be false.'
      });
    }

    if (config.offlineOnly === true && config.allowLiveGoogleServices === true) {
      errors.push({
        code: 'CFG_OFFLINE_CONFLICT',
        path: '$.allowLiveGoogleServices',
        message: 'allowLiveGoogleServices cannot be true when offlineOnly is true.'
      });
    }

    if (config.locale === 'id' && config.formulaSeparator === ',') {
      warnings.push({
        code: 'CFG_LOCALE_SEPARATOR_MISMATCH',
        path: '$.formulaSeparator',
        message: 'Indonesian locale (id) typically uses ";" as Google Sheets formula separator.'
      });
    }

    return {
      valid: errors.length === 0,
      errors: errors,
      warnings: warnings
    };
  }

  /**
   * Sanitizes a log payload so only approved metadata keys are emitted (never raw answers).
   */
  function sanitizeLogPayload(payload, allowedFields) {
    var whitelist = Array.isArray(allowedFields)
      ? allowedFields
      : ['stage', 'fieldCode', 'itemId', 'formResponseId', 'responseId', 'autoRid', 'reasonCode', 'sectionId', 'code', 'severity', 'status', 'count', 'event'];
    var sanitized = {};
    if (!payload || typeof payload !== 'object') {
      return sanitized;
    }
    var keys = Object.keys(payload);
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (whitelist.indexOf(k) !== -1) {
        var val = payload[k];
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean' || val === null) {
          sanitized[k] = val;
        }
      }
    }
    return sanitized;
  }

  /**
   * Creates an isolated Configuration Registry instance.
   */
  function createRegistry() {
    var store = {};

    function register(id, configObj) {
      if (typeof id !== 'string' || !/^[A-Z0-9_]{3,64}$/.test(id)) {
        throw new Error('Invalid registry config id: ' + String(id));
      }
      var validation = validateConfig(configObj);
      if (!validation.valid) {
        var err = new Error('Configuration validation failed for "' + id + '" (' + validation.errors.length + ' error(s)).');
        err.validationErrors = validation.errors;
        throw err;
      }
      store[id] = deepClone(configObj);
      return deepClone(store[id]);
    }

    function get(id) {
      if (!Object.prototype.hasOwnProperty.call(store, id)) {
        return null;
      }
      return deepClone(store[id]);
    }

    function has(id) {
      return Object.prototype.hasOwnProperty.call(store, id);
    }

    function list() {
      return Object.keys(store);
    }

    function remove(id) {
      if (Object.prototype.hasOwnProperty.call(store, id)) {
        delete store[id];
        return true;
      }
      return false;
    }

    function reset() {
      store = {};
    }

    return {
      register: register,
      get: get,
      has: has,
      list: list,
      remove: remove,
      reset: reset
    };
  }

  return {
    SUPPORTED_SCHEMA_VERSIONS: SUPPORTED_SCHEMA_VERSIONS,
    ALLOWED_STAGES: ALLOWED_STAGES,
    ALLOWED_ENVIRONMENTS: ALLOWED_ENVIRONMENTS,
    SUPPORTED_LOCALES: SUPPORTED_LOCALES,
    SECURE_PRIVACY_DEFAULTS: SECURE_PRIVACY_DEFAULTS,
    I18N_BUNDLES: I18N_BUNDLES,
    deepClone: deepClone,
    getDefaultConfig: getDefaultConfig,
    parseSemVer: parseSemVer,
    compareSemVer: compareSemVer,
    isSupportedSchemaVersion: isSupportedSchemaVersion,
    assertCompatibleSchemaVersion: assertCompatibleSchemaVersion,
    createEnvironmentConfig: createEnvironmentConfig,
    getSupportedLocales: getSupportedLocales,
    getFormulaSeparator: getFormulaSeparator,
    getLabel: getLabel,
    isValidStage: isValidStage,
    buildNamespacedKey: buildNamespacedKey,
    assertStageIsolation: assertStageIsolation,
    detectStageContamination: detectStageContamination,
    filterByStage: filterByStage,
    enforceSecureDefaults: enforceSecureDefaults,
    validateConfig: validateConfig,
    sanitizeLogPayload: sanitizeLogPayload,
    createRegistry: createRegistry
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAConfig;
}
