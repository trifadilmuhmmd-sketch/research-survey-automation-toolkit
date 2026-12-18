/**
 * tests/unit/config_engine.test.js — Unit Tests for Core Configuration Engine
 */
'use strict';

const { createSuite } = require('../test_harness');
const RSAConfig = require('../../src/core/config/config_engine.gs');

function run() {
  const s = createSuite('Configuration Engine');

  s.test('CFG-01', 'Default configuration satisfies all secure defaults and passes validation', function () {
    const cfg = RSAConfig.getDefaultConfig();
    const res = RSAConfig.validateConfig(cfg);
    s.assert(res.valid === true, 'Default config should be valid');
    s.assertEqual(cfg.stage, 'PILOT');
    s.assertEqual(cfg.privacyDefaults.collectEmail, false);
    s.assertEqual(cfg.privacyDefaults.startUnpublished, true);
    s.assertEqual(cfg.duplicateDetection.autoDeleteSoftDuplicates, false);
    s.assertEqual(cfg.logging.includeAnswerValues, false);
  });

  s.test('CFG-02', 'Configuration registry registers, retrieves, lists, and isolates clones', function () {
    const reg = RSAConfig.createRegistry();
    const cfg = RSAConfig.getDefaultConfig({ locale: 'id' });
    reg.register('SURVEY_ID_DEMO', cfg);
    s.assert(reg.has('SURVEY_ID_DEMO'), 'Registry should contain registered ID');
    const fetched = reg.get('SURVEY_ID_DEMO');
    s.assertEqual(fetched.locale, 'id');
    s.assertEqual(fetched.formulaSeparator, ';');
    // Mutating fetched object must not mutate stored copy
    fetched.locale = 'en';
    s.assertEqual(reg.get('SURVEY_ID_DEMO').locale, 'id');
    s.assertDeepEqual(reg.list(), ['SURVEY_ID_DEMO']);
    reg.reset();
    s.assertEqual(reg.list().length, 0);
  });

  s.test('CFG-03', 'Registry rejects invalid configuration on register()', function () {
    const reg = RSAConfig.createRegistry();
    const bad = RSAConfig.getDefaultConfig();
    bad.privacyDefaults.collectEmail = true;
    s.assertThrows(function () {
      reg.register('BAD_CFG', bad);
    }, 'Configuration validation failed');
  });

  s.test('CFG-04', 'Schema version management parses and compares SemVer accurately', function () {
    s.assert(RSAConfig.isSupportedSchemaVersion('1.0.0'), '1.0.0 should be supported');
    s.assert(!RSAConfig.isSupportedSchemaVersion('2.0.0'), '2.0.0 should not be supported');
    s.assertEqual(RSAConfig.compareSemVer('1.0.0', '1.1.0'), -1);
    s.assertEqual(RSAConfig.compareSemVer('1.2.0', '1.2.0'), 0);
    s.assertEqual(RSAConfig.compareSemVer('2.0.0', '1.9.9'), 1);
    s.assertEqual(RSAConfig.compareSemVer('invalid', '1.0.0'), null);
    s.assertThrows(function () {
      RSAConfig.assertCompatibleSchemaVersion('9.9.9');
    }, 'Unsupported schemaVersion');
  });

  s.test('CFG-05', 'Environment config enforces offlineOnly guardrails', function () {
    const dev = RSAConfig.createEnvironmentConfig('DEVELOPMENT');
    s.assertEqual(dev.offlineOnly, true);
    s.assertEqual(dev.allowLiveGoogleServices, false);
    const testEnv = RSAConfig.createEnvironmentConfig('testing');
    s.assertEqual(testEnv.environment, 'TESTING');
    s.assertThrows(function () {
      RSAConfig.createEnvironmentConfig('UNKNOWN_ENV');
    }, 'Invalid environment');
  });

  s.test('CFG-06', 'PILOT and MAIN isolation keys and contamination detector work accurately', function () {
    const pilotKey = RSAConfig.buildNamespacedKey('RSA_', 'PILOT', 'RID_SEQ');
    const mainKey = RSAConfig.buildNamespacedKey('RSA_', 'MAIN', 'RID_SEQ');
    s.assertEqual(pilotKey, 'RSA_PILOT_RID_SEQ');
    s.assertEqual(mainKey, 'RSA_MAIN_RID_SEQ');
    s.assert(pilotKey !== mainKey, 'PILOT and MAIN keys must never collide');

    const isoOk = RSAConfig.assertStageIsolation('MAIN', 'MAIN');
    s.assert(isoOk.isolated === true);
    const isoFail = RSAConfig.assertStageIsolation('MAIN', 'PILOT');
    s.assert(isoFail.isolated === false);
    s.assertEqual(isoFail.code, 'CFG_STAGE_CONTAMINATION');

    const mixed = [
      { responseId: 'R1', stage: 'MAIN' },
      { responseId: 'R2', stage: 'PILOT' }
    ];
    const contam = RSAConfig.detectStageContamination(mixed, 'MAIN');
    s.assert(contam.hasContamination === true);
    s.assertEqual(contam.contaminatedCount, 1);
    s.assertEqual(RSAConfig.filterByStage(mixed, 'MAIN').length, 1);
  });

  s.test('CFG-07', 'Internationalization supports EN and ID bundles plus custom overrides', function () {
    s.assertEqual(RSAConfig.getLabel('en', 'submit'), 'SUBMIT');
    s.assertEqual(RSAConfig.getLabel('id', 'submit'), 'KIRIM');
    s.assertEqual(RSAConfig.getLabel('id', 'submit', { submit: 'SELESAI' }), 'SELESAI');
    s.assertEqual(RSAConfig.getFormulaSeparator('en'), ',');
    s.assertEqual(RSAConfig.getFormulaSeparator('id'), ';');
  });

  s.test('CFG-08', 'Validation rejects insecure privacy, auto-delete, offline conflict, and raw log flags', function () {
    const bad = RSAConfig.getDefaultConfig();
    bad.privacyDefaults.collectEmail = true;
    bad.privacyDefaults.logRawAnswers = true;
    bad.duplicateDetection.autoDeleteSoftDuplicates = true;
    bad.logging.includeAnswerValues = true;
    bad.offlineOnly = true;
    bad.allowLiveGoogleServices = true;

    const res = RSAConfig.validateConfig(bad);
    s.assert(res.valid === false);
    const codes = res.errors.map(function (e) { return e.code; });
    s.assert(codes.indexOf('CFG_PRIVACY_VIOLATION') !== -1);
    s.assert(codes.indexOf('CFG_LOG_RAW_ANSWERS_FORBIDDEN') !== -1);
    s.assert(codes.indexOf('CFG_AUTO_DELETE_FORBIDDEN') !== -1);
    s.assert(codes.indexOf('CFG_LOG_ANSWER_LEAK_RISK') !== -1);
    s.assert(codes.indexOf('CFG_OFFLINE_CONFLICT') !== -1);

    const hardened = RSAConfig.enforceSecureDefaults(bad);
    hardened.allowLiveGoogleServices = false;
    s.assert(RSAConfig.validateConfig(hardened).valid === true, 'enforceSecureDefaults must restore secure posture');
  });

  s.test('CFG-09', 'sanitizeLogPayload strips non-whitelisted fields including raw respondent answers', function () {
    const raw = {
      stage: 'MAIN',
      fieldCode: 'SUGGESTION',
      responseId: 'R-100',
      rawAnswer: 'SECRET_RESPONDENT_ANSWER_999',
      answers: { SUGGESTION: 'SECRET_RESPONDENT_ANSWER_999' }
    };
    const safe = RSAConfig.sanitizeLogPayload(raw);
    const serialized = JSON.stringify(safe);
    s.assertEqual(safe.stage, 'MAIN');
    s.assertEqual(safe.fieldCode, 'SUGGESTION');
    s.assert(serialized.indexOf('SECRET_RESPONDENT_ANSWER_999') === -1, 'Sanitized log must never contain answer text');
  });

  return s.summary();
}

module.exports = { run: run };
