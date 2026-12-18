/**
 * src/core/schema/schema_validator.gs — Schema Validation Engine (SurveySchema v1.0)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js (zero external dependencies).
 *
 * IMPORTANT ARCHITECTURAL DISTINCTION:
 * 1. Contract Validation (`validateSchemaContract`): Evaluates a clearly scoped subset of
 *    JSON Schema Draft 2020-12 keywords (`type`, `required`, `additionalProperties`, `const`,
 *    `enum`, `pattern`, `minLength`, `minItems`, `minimum`, `maximum`, `properties`, `items`).
 *    It does NOT claim full Draft 2020-12 conformance (e.g., `$ref`, `allOf`, `oneOf`, `anyOf`,
 *    `if/then/else`, `patternProperties`, `format`, `unevaluatedProperties` are not evaluated).
 * 2. Business Rule Validation (`validateBusinessRules`): Evaluates survey-domain invariants
 *    that JSON Schema cannot express cleanly: unique fieldCode/sectionId, circular branching
 *    detection (DFS), native Google Forms branching restrictions, exclusive option membership,
 *    missing value code uniqueness, and locked privacy/stage guardrails.
 */

var RSASchemaValidator = (function () {
  'use strict';

  var SUPPORTED_QUESTION_TYPES = Object.freeze([
    'MULTIPLE_CHOICE',
    'CHECKBOX',
    'SCALE',
    'TEXT',
    'PARAGRAPH_TEXT',
    'LIST'
  ]);

  var NATIVE_BRANCH_TYPES = Object.freeze(['MULTIPLE_CHOICE', 'LIST']);
  var CHOICE_TYPES = Object.freeze(['MULTIPLE_CHOICE', 'CHECKBOX', 'LIST']);

  var CONTRACT_KEYWORDS_IMPLEMENTED = Object.freeze([
    'type',
    'required',
    'additionalProperties',
    'const',
    'enum',
    'pattern',
    'minLength',
    'minItems',
    'minimum',
    'maximum',
    'properties',
    'items'
  ]);

  var CONTRACT_KEYWORDS_NOT_IMPLEMENTED = Object.freeze([
    '$ref',
    '$defs',
    'allOf',
    'anyOf',
    'oneOf',
    'not',
    'if/then/else',
    'patternProperties',
    'unevaluatedProperties',
    'format',
    'dependentRequired'
  ]);

  function makeIssue(code, layer, severity, path, message) {
    return {
      code: code,
      layer: layer,
      severity: severity,
      path: path,
      message: message
    };
  }

  function getJsonType(val) {
    if (val === null) return 'null';
    if (Array.isArray(val)) return 'array';
    if (typeof val === 'number') {
      return Math.floor(val) === val && isFinite(val) ? 'integer' : 'number';
    }
    return typeof val;
  }

  function matchesSchemaType(val, expectedType) {
    var actual = getJsonType(val);
    if (expectedType === 'number') {
      return actual === 'number' || actual === 'integer';
    }
    return actual === expectedType;
  }

  /**
   * Recursive subset validator for JSON Schema Draft 2020-12 contract definitions.
   */
  function validateAgainstContractNode(value, schemaNode, currentPath, errors) {
    if (!schemaNode || typeof schemaNode !== 'object') {
      return;
    }

    if (schemaNode.type !== undefined) {
      if (!matchesSchemaType(value, schemaNode.type)) {
        errors.push(
          makeIssue(
            'CONTRACT_TYPE_MISMATCH',
            'CONTRACT',
            'ERROR',
            currentPath,
            'Expected type "' + schemaNode.type + '" but received "' + getJsonType(value) + '".'
          )
        );
        return;
      }
    }

    if (Object.prototype.hasOwnProperty.call(schemaNode, 'const')) {
      if (value !== schemaNode.const) {
        errors.push(
          makeIssue(
            'CONTRACT_CONST_MISMATCH',
            'CONTRACT',
            'ERROR',
            currentPath,
            'Value must equal constant "' + String(schemaNode.const) + '".'
          )
        );
      }
    }

    if (Array.isArray(schemaNode.enum)) {
      if (schemaNode.enum.indexOf(value) === -1) {
        errors.push(
          makeIssue(
            'CONTRACT_ENUM_MISMATCH',
            'CONTRACT',
            'ERROR',
            currentPath,
            'Value must be one of: ' + schemaNode.enum.join(', ') + '.'
          )
        );
      }
    }

    if (typeof value === 'string') {
      if (typeof schemaNode.minLength === 'number' && value.length < schemaNode.minLength) {
        errors.push(
          makeIssue(
            'CONTRACT_MIN_LENGTH',
            'CONTRACT',
            'ERROR',
            currentPath,
            'String length must be at least ' + schemaNode.minLength + '.'
          )
        );
      }
      if (typeof schemaNode.pattern === 'string') {
        var rx = new RegExp(schemaNode.pattern);
        if (!rx.test(value)) {
          errors.push(
            makeIssue(
              'CONTRACT_PATTERN_MISMATCH',
              'CONTRACT',
              'ERROR',
              currentPath,
              'String does not match required pattern: ' + schemaNode.pattern
            )
          );
        }
      }
    }

    if (typeof value === 'number') {
      if (typeof schemaNode.minimum === 'number' && value < schemaNode.minimum) {
        errors.push(
          makeIssue(
            'CONTRACT_MINIMUM',
            'CONTRACT',
            'ERROR',
            currentPath,
            'Numeric value must be >= ' + schemaNode.minimum + '.'
          )
        );
      }
      if (typeof schemaNode.maximum === 'number' && value > schemaNode.maximum) {
        errors.push(
          makeIssue(
            'CONTRACT_MAXIMUM',
            'CONTRACT',
            'ERROR',
            currentPath,
            'Numeric value must be <= ' + schemaNode.maximum + '.'
          )
        );
      }
    }

    if (Array.isArray(value)) {
      if (typeof schemaNode.minItems === 'number' && value.length < schemaNode.minItems) {
        errors.push(
          makeIssue(
            'CONTRACT_MIN_ITEMS',
            'CONTRACT',
            'ERROR',
            currentPath,
            'Array must contain at least ' + schemaNode.minItems + ' item(s).'
          )
        );
      }
      if (schemaNode.items && typeof schemaNode.items === 'object') {
        for (var i = 0; i < value.length; i++) {
          validateAgainstContractNode(value[i], schemaNode.items, currentPath + '[' + i + ']', errors);
        }
      }
    }

    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      if (Array.isArray(schemaNode.required)) {
        for (var r = 0; r < schemaNode.required.length; r++) {
          var reqKey = schemaNode.required[r];
          if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
            errors.push(
              makeIssue(
                'CONTRACT_REQUIRED_FIELD',
                'CONTRACT',
                'ERROR',
                currentPath + '.' + reqKey,
                'Missing required property "' + reqKey + '".'
              )
            );
          }
        }
      }

      var props = schemaNode.properties || {};
      var keys = Object.keys(value);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        var propPath = currentPath + '.' + key;
        if (Object.prototype.hasOwnProperty.call(props, key)) {
          validateAgainstContractNode(value[key], props[key], propPath, errors);
        } else if (schemaNode.additionalProperties === false) {
          errors.push(
            makeIssue(
              'CONTRACT_ADDITIONAL_PROPERTY',
              'CONTRACT',
              'ERROR',
              propPath,
              'Unexpected property "' + key + '" is not allowed by schema contract.'
            )
          );
        } else if (schemaNode.additionalProperties && typeof schemaNode.additionalProperties === 'object') {
          validateAgainstContractNode(value[key], schemaNode.additionalProperties, propPath, errors);
        }
      }
    }
  }

  /**
   * Layer 1: Validates a survey document against the JSON Schema Draft 2020-12 contract subset.
   */
  function validateSchemaContract(doc, jsonSchemaDef) {
    var errors = [];
    if (!jsonSchemaDef || typeof jsonSchemaDef !== 'object') {
      errors.push(
        makeIssue(
          'CONTRACT_SCHEMA_MISSING',
          'CONTRACT',
          'ERROR',
          '$',
          'JSON Schema contract definition was not supplied.'
        )
      );
      return {
        valid: false,
        errors: errors,
        contractValidationScope: {
          standard: 'JSON Schema Draft 2020-12 (Subset Only — Not Full Conformance)',
          implementedKeywords: CONTRACT_KEYWORDS_IMPLEMENTED.slice(),
          notImplementedKeywords: CONTRACT_KEYWORDS_NOT_IMPLEMENTED.slice()
        }
      };
    }

    validateAgainstContractNode(doc, jsonSchemaDef, '$', errors);

    return {
      valid: errors.length === 0,
      errors: errors,
      contractValidationScope: {
        standard: 'JSON Schema Draft 2020-12 (Subset Only — Not Full Conformance)',
        implementedKeywords: CONTRACT_KEYWORDS_IMPLEMENTED.slice(),
        notImplementedKeywords: CONTRACT_KEYWORDS_NOT_IMPLEMENTED.slice()
      }
    };
  }

  /**
   * Detects circular branching cycles in section navigation graph using DFS.
   * Returns array of cycle paths (e.g. ['SEC_A', 'SEC_B', 'SEC_A']).
   */
  function detectCircularBranching(sections) {
    var adjacency = {};
    var i, j;

    for (i = 0; i < sections.length; i++) {
      var sec = sections[i];
      if (!sec || typeof sec.sectionId !== 'string') continue;
      var targets = [];
      if (typeof sec.defaultNext === 'string' && sec.defaultNext !== 'SUBMIT') {
        targets.push(sec.defaultNext);
      }
      var qs = Array.isArray(sec.questions) ? sec.questions : [];
      for (j = 0; j < qs.length; j++) {
        var q = qs[j];
        if (q && q.branches && typeof q.branches === 'object') {
          var bKeys = Object.keys(q.branches);
          for (var b = 0; b < bKeys.length; b++) {
            var tgt = q.branches[bKeys[b]];
            if (typeof tgt === 'string' && tgt !== 'SUBMIT' && targets.indexOf(tgt) === -1) {
              targets.push(tgt);
            }
          }
        }
      }
      adjacency[sec.sectionId] = targets;
    }

    var state = {}; // 0/undefined = unvisited, 1 = visiting, 2 = visited
    var stack = [];
    var cycles = [];
    var seenCycleSignatures = {};

    function dfs(node) {
      state[node] = 1;
      stack.push(node);

      var neighbors = adjacency[node] || [];
      for (var n = 0; n < neighbors.length; n++) {
        var next = neighbors[n];
        if (!Object.prototype.hasOwnProperty.call(adjacency, next)) {
          continue; // Broken target handled separately
        }
        if (state[next] === 1) {
          var startIdx = stack.indexOf(next);
          var cyclePath = stack.slice(startIdx);
          cyclePath.push(next);
          var sig = cyclePath.join('->');
          if (!seenCycleSignatures[sig]) {
            seenCycleSignatures[sig] = true;
            cycles.push(cyclePath);
          }
        } else if (!state[next]) {
          dfs(next);
        }
      }

      stack.pop();
      state[node] = 2;
    }

    var nodeIds = Object.keys(adjacency);
    for (i = 0; i < nodeIds.length; i++) {
      if (!state[nodeIds[i]]) {
        dfs(nodeIds[i]);
      }
    }

    return cycles;
  }

  /**
   * Computes reachable section IDs starting from sections[0].
   */
  function findUnreachableSections(sections) {
    if (!Array.isArray(sections) || sections.length === 0) return [];
    var sectionMap = {};
    var i, j;
    for (i = 0; i < sections.length; i++) {
      if (sections[i] && typeof sections[i].sectionId === 'string') {
        sectionMap[sections[i].sectionId] = sections[i];
      }
    }
    var visited = {};
    var queue = [];
    if (sections[0] && sections[0].sectionId) {
      queue.push(sections[0].sectionId);
      visited[sections[0].sectionId] = true;
    }

    while (queue.length > 0) {
      var currId = queue.shift();
      var sec = sectionMap[currId];
      if (!sec) continue;
      var nextTargets = [];
      if (typeof sec.defaultNext === 'string' && sec.defaultNext !== 'SUBMIT') {
        nextTargets.push(sec.defaultNext);
      }
      var qs = Array.isArray(sec.questions) ? sec.questions : [];
      for (j = 0; j < qs.length; j++) {
        var q = qs[j];
        if (q && q.branches && typeof q.branches === 'object') {
          var bKeys = Object.keys(q.branches);
          for (var b = 0; b < bKeys.length; b++) {
            var tgt = q.branches[bKeys[b]];
            if (typeof tgt === 'string' && tgt !== 'SUBMIT') {
              nextTargets.push(tgt);
            }
          }
        }
      }
      for (var t = 0; t < nextTargets.length; t++) {
        var targetId = nextTargets[t];
        if (sectionMap[targetId] && !visited[targetId]) {
          visited[targetId] = true;
          queue.push(targetId);
        }
      }
    }

    var unreachable = [];
    for (i = 0; i < sections.length; i++) {
      var sid = sections[i] && sections[i].sectionId;
      if (sid && !visited[sid]) {
        unreachable.push(sid);
      }
    }
    return unreachable;
  }

  /**
   * Layer 2: Validates survey domain business rules.
   */
  function validateBusinessRules(doc) {
    var errors = [];
    var warnings = [];

    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      errors.push(makeIssue('BIZ_DOC_NOT_OBJECT', 'BUSINESS_RULE', 'ERROR', '$', 'Survey schema document must be an object.'));
      return { valid: false, errors: errors, warnings: warnings };
    }

    // 1. Schema version
    if (doc.schemaVersion !== '1.0.0') {
      errors.push(makeIssue('BIZ_UNSUPPORTED_VERSION', 'BUSINESS_RULE', 'ERROR', '$.schemaVersion', 'Only SurveySchema v1.0.0 is supported.'));
    }

    // 2. Privacy defaults
    var pd = doc.metadata && doc.metadata.privacyDefaults;
    if (!pd || typeof pd !== 'object') {
      errors.push(makeIssue('BIZ_PRIVACY_MISSING', 'BUSINESS_RULE', 'ERROR', '$.metadata.privacyDefaults', 'metadata.privacyDefaults is required.'));
    } else {
      var privacyRules = [
        ['collectEmail', false],
        ['requireLogin', false],
        ['isQuiz', false],
        ['shuffleQuestions', false],
        ['allowResponseEdits', false],
        ['publishSummary', false],
        ['startUnpublished', true]
      ];
      for (var p = 0; p < privacyRules.length; p++) {
        var pKey = privacyRules[p][0];
        var pExpected = privacyRules[p][1];
        if (pd[pKey] !== pExpected) {
          errors.push(
            makeIssue(
              'BIZ_PRIVACY_VIOLATION',
              'BUSINESS_RULE',
              'ERROR',
              '$.metadata.privacyDefaults.' + pKey,
              'Privacy default "' + pKey + '" must be ' + String(pExpected) + '.'
            )
          );
        }
      }
    }

    // 3. Stage isolation
    if (!doc.stages || doc.stages.defaultStage !== 'PILOT' || doc.stages.excludePilotFromMainQuota !== true) {
      errors.push(
        makeIssue(
          'BIZ_STAGE_ISOLATION',
          'BUSINESS_RULE',
          'ERROR',
          '$.stages',
          'stages must set defaultStage="PILOT" and excludePilotFromMainQuota=true.'
        )
      );
    }

    // 4. Duplicate detection policy
    if (doc.duplicateDetection) {
      if (doc.duplicateDetection.exactByFormResponseId !== true) {
        errors.push(makeIssue('BIZ_DEDUP_EXACT_REQUIRED', 'BUSINESS_RULE', 'ERROR', '$.duplicateDetection.exactByFormResponseId', 'exactByFormResponseId must be true.'));
      }
      if (doc.duplicateDetection.autoDeleteSoftDuplicates !== false) {
        errors.push(makeIssue('BIZ_DEDUP_AUTODELETE_FORBIDDEN', 'BUSINESS_RULE', 'ERROR', '$.duplicateDetection.autoDeleteSoftDuplicates', 'autoDeleteSoftDuplicates must be false.'));
      }
    }

    // 5. Missing value policy validation
    if (!doc.missingValuePolicy || !Array.isArray(doc.missingValuePolicy.categories) || doc.missingValuePolicy.categories.length === 0) {
      errors.push(makeIssue('BIZ_MISSING_POLICY_EMPTY', 'BUSINESS_RULE', 'ERROR', '$.missingValuePolicy.categories', 'missingValuePolicy.categories must be a non-empty array.'));
    } else {
      var seenMissingCodes = {};
      var seenNumericCodes = {};
      var cats = doc.missingValuePolicy.categories;
      for (var m = 0; m < cats.length; m++) {
        var cat = cats[m];
        var catPath = '$.missingValuePolicy.categories[' + m + ']';
        if (!cat || typeof cat.code !== 'string' || cat.code.trim() === '') {
          errors.push(makeIssue('BIZ_MISSING_CODE_INVALID', 'BUSINESS_RULE', 'ERROR', catPath + '.code', 'Missing value category code must be a non-empty string.'));
        } else if (seenMissingCodes[cat.code]) {
          errors.push(makeIssue('BIZ_MISSING_CODE_DUPLICATE', 'BUSINESS_RULE', 'ERROR', catPath + '.code', 'Duplicate missing value code: ' + cat.code));
        } else {
          seenMissingCodes[cat.code] = true;
        }

        if (typeof cat.numericCode !== 'number' || Math.floor(cat.numericCode) !== cat.numericCode || cat.numericCode > -1) {
          errors.push(makeIssue('BIZ_MISSING_NUMCODE_INVALID', 'BUSINESS_RULE', 'ERROR', catPath + '.numericCode', 'Missing value numericCode must be a negative integer <= -1.'));
        } else if (seenNumericCodes[cat.numericCode]) {
          errors.push(makeIssue('BIZ_MISSING_NUMCODE_DUPLICATE', 'BUSINESS_RULE', 'ERROR', catPath + '.numericCode', 'Duplicate missing value numericCode: ' + cat.numericCode));
        } else {
          seenNumericCodes[cat.numericCode] = true;
        }
      }
    }

    // 6. Sections & Questions validation
    if (!Array.isArray(doc.sections) || doc.sections.length === 0) {
      errors.push(makeIssue('BIZ_SECTIONS_EMPTY', 'BUSINESS_RULE', 'ERROR', '$.sections', 'sections must be a non-empty array.'));
      return { valid: false, errors: errors, warnings: warnings };
    }

    var sectionIds = {};
    var fieldCodes = {};
    var i, j;

    for (i = 0; i < doc.sections.length; i++) {
      var s = doc.sections[i];
      var sPath = '$.sections[' + i + ']';
      if (!s || typeof s.sectionId !== 'string' || !/^SEC_[A-Z0-9_]+$/.test(s.sectionId)) {
        errors.push(makeIssue('BIZ_INVALID_SECTION_ID', 'BUSINESS_RULE', 'ERROR', sPath + '.sectionId', 'Invalid sectionId: ' + String(s && s.sectionId)));
      } else if (sectionIds[s.sectionId]) {
        errors.push(makeIssue('BIZ_DUPLICATE_SECTION_ID', 'BUSINESS_RULE', 'ERROR', sPath + '.sectionId', 'Duplicate sectionId: ' + s.sectionId));
      } else {
        sectionIds[s.sectionId] = true;
      }
    }

    for (i = 0; i < doc.sections.length; i++) {
      var sec = doc.sections[i];
      var secPath = '$.sections[' + i + ']';
      if (!sec || typeof sec !== 'object') continue;

      if (sec.defaultNext !== 'SUBMIT' && !sectionIds[sec.defaultNext]) {
        errors.push(
          makeIssue(
            'BIZ_BROKEN_DEFAULT_NEXT',
            'BUSINESS_RULE',
            'ERROR',
            secPath + '.defaultNext',
            'Broken defaultNext target "' + String(sec.defaultNext) + '" in section ' + String(sec.sectionId) + '.'
          )
        );
      }

      if (!Array.isArray(sec.questions) || sec.questions.length === 0) {
        errors.push(makeIssue('BIZ_SECTION_NO_QUESTIONS', 'BUSINESS_RULE', 'ERROR', secPath + '.questions', 'Section must contain at least one question.'));
        continue;
      }

      for (j = 0; j < sec.questions.length; j++) {
        var q = sec.questions[j];
        var qPath = secPath + '.questions[' + j + ']';
        if (!q || typeof q !== 'object') continue;

        // fieldCode uniqueness & pattern
        if (typeof q.fieldCode !== 'string' || !/^[A-Z][A-Z0-9_]{1,24}$/.test(q.fieldCode)) {
          errors.push(makeIssue('BIZ_INVALID_FIELD_CODE', 'BUSINESS_RULE', 'ERROR', qPath + '.fieldCode', 'Invalid fieldCode: ' + String(q.fieldCode)));
        } else if (fieldCodes[q.fieldCode]) {
          errors.push(makeIssue('BIZ_DUPLICATE_FIELD_CODE', 'BUSINESS_RULE', 'ERROR', qPath + '.fieldCode', 'Duplicate fieldCode: ' + q.fieldCode));
        } else {
          fieldCodes[q.fieldCode] = true;
        }

        // Question type validation
        if (SUPPORTED_QUESTION_TYPES.indexOf(q.type) === -1) {
          errors.push(makeIssue('BIZ_INVALID_QUESTION_TYPE', 'BUSINESS_RULE', 'ERROR', qPath + '.type', 'Unsupported question type: ' + String(q.type)));
        }

        // Required field check
        if (typeof q.required !== 'boolean') {
          errors.push(makeIssue('BIZ_REQUIRED_NOT_BOOLEAN', 'BUSINESS_RULE', 'ERROR', qPath + '.required', 'Question required property must be boolean.'));
        }

        // Options check for choice types
        if (CHOICE_TYPES.indexOf(q.type) !== -1) {
          if (!Array.isArray(q.options) || q.options.length === 0) {
            errors.push(makeIssue('BIZ_CHOICE_OPTIONS_MISSING', 'BUSINESS_RULE', 'ERROR', qPath + '.options', 'Choice question ' + q.fieldCode + ' must define non-empty options.'));
          } else {
            var optSeen = {};
            for (var o = 0; o < q.options.length; o++) {
              if (optSeen[q.options[o]]) {
                errors.push(makeIssue('BIZ_DUPLICATE_OPTION', 'BUSINESS_RULE', 'ERROR', qPath + '.options[' + o + ']', 'Duplicate option in ' + q.fieldCode + '.'));
              }
              optSeen[q.options[o]] = true;
            }
          }
        }

        // Scale bounds validation
        if (q.type === 'SCALE') {
          if (!q.scaleBounds || typeof q.scaleBounds.min !== 'number' || typeof q.scaleBounds.max !== 'number') {
            errors.push(makeIssue('BIZ_SCALE_BOUNDS_MISSING', 'BUSINESS_RULE', 'ERROR', qPath + '.scaleBounds', 'SCALE question ' + q.fieldCode + ' must define numeric scaleBounds.min and max.'));
          } else if (q.scaleBounds.min >= q.scaleBounds.max) {
            errors.push(makeIssue('BIZ_SCALE_BOUNDS_INVALID', 'BUSINESS_RULE', 'ERROR', qPath + '.scaleBounds', 'scaleBounds.min must be strictly less than scaleBounds.max in ' + q.fieldCode + '.'));
          }
        }

        // Validation rules check
        if (q.validation && typeof q.validation === 'object') {
          if (q.validation.kind === 'INTEGER_RANGE') {
            if (typeof q.validation.min !== 'number' || typeof q.validation.max !== 'number' || q.validation.min > q.validation.max) {
              errors.push(makeIssue('BIZ_INVALID_INTEGER_RANGE', 'BUSINESS_RULE', 'ERROR', qPath + '.validation', 'INTEGER_RANGE validation requires min <= max in ' + q.fieldCode + '.'));
            }
          } else if (q.validation.kind === 'REGEX') {
            if (typeof q.validation.pattern !== 'string' || q.validation.pattern.length === 0) {
              errors.push(makeIssue('BIZ_INVALID_REGEX_PATTERN', 'BUSINESS_RULE', 'ERROR', qPath + '.validation.pattern', 'REGEX validation requires a non-empty pattern in ' + q.fieldCode + '.'));
            } else {
              try {
                new RegExp(q.validation.pattern);
              } catch (rxErr) {
                errors.push(makeIssue('BIZ_MALFORMED_REGEX', 'BUSINESS_RULE', 'ERROR', qPath + '.validation.pattern', 'Malformed regex pattern in ' + q.fieldCode + '.'));
              }
            }
          }
        }

        // Branching validation
        if (q.branches && typeof q.branches === 'object' && Object.keys(q.branches).length > 0) {
          if (NATIVE_BRANCH_TYPES.indexOf(q.type) === -1) {
            errors.push(
              makeIssue(
                'BIZ_NATIVE_BRANCH_UNSUPPORTED',
                'BUSINESS_RULE',
                'ERROR',
                qPath + '.branches',
                'Native Google Forms limitation: ' + q.fieldCode + ' (' + q.type + ') cannot branch.'
              )
            );
          }
          var bKeys = Object.keys(q.branches);
          for (var b = 0; b < bKeys.length; b++) {
            var opt = bKeys[b];
            var target = q.branches[opt];
            if (!Array.isArray(q.options) || q.options.indexOf(opt) === -1) {
              errors.push(
                makeIssue(
                  'BIZ_BRANCH_OPTION_MISSING',
                  'BUSINESS_RULE',
                  'ERROR',
                  qPath + '.branches',
                  'Branch option "' + opt + '" not found in options of ' + q.fieldCode + '.'
                )
              );
            }
            if (target !== 'SUBMIT' && !sectionIds[target]) {
              errors.push(
                makeIssue(
                  'BIZ_BROKEN_BRANCH_TARGET',
                  'BUSINESS_RULE',
                  'ERROR',
                  qPath + '.branches',
                  'Broken branch target "' + String(target) + '" in ' + q.fieldCode + '.'
                )
              );
            }
          }
        }

        // Exclusive options validation
        if (Array.isArray(q.exclusiveOptions) && q.exclusiveOptions.length > 0) {
          if (q.type !== 'CHECKBOX') {
            errors.push(
              makeIssue(
                'BIZ_EXCLUSIVE_NON_CHECKBOX',
                'BUSINESS_RULE',
                'ERROR',
                qPath + '.exclusiveOptions',
                'exclusiveOptions is only valid for CHECKBOX questions (' + q.fieldCode + ').'
              )
            );
          }
          for (var ex = 0; ex < q.exclusiveOptions.length; ex++) {
            var exOpt = q.exclusiveOptions[ex];
            if (!Array.isArray(q.options) || q.options.indexOf(exOpt) === -1) {
              errors.push(
                makeIssue(
                  'BIZ_EXCLUSIVE_OPTION_MISSING',
                  'BUSINESS_RULE',
                  'ERROR',
                  qPath + '.exclusiveOptions[' + ex + ']',
                  'Exclusive option "' + exOpt + '" missing from options of ' + q.fieldCode + '.'
                )
              );
            }
          }
        }
      }
    }

    // 7. Fingerprint fields reference check
    if (doc.duplicateDetection && Array.isArray(doc.duplicateDetection.fingerprintFields)) {
      var fpFields = doc.duplicateDetection.fingerprintFields;
      for (var f = 0; f < fpFields.length; f++) {
        if (!fieldCodes[fpFields[f]]) {
          errors.push(
            makeIssue(
              'BIZ_UNKNOWN_FINGERPRINT_FIELD',
              'BUSINESS_RULE',
              'ERROR',
              '$.duplicateDetection.fingerprintFields[' + f + ']',
              'Fingerprint field "' + fpFields[f] + '" does not match any question fieldCode.'
            )
          );
        }
      }
    }

    // 8. Circular branching detection
    var cycles = detectCircularBranching(doc.sections);
    for (var c = 0; c < cycles.length; c++) {
      errors.push(
        makeIssue(
          'BIZ_CIRCULAR_BRANCHING',
          'BUSINESS_RULE',
          'ERROR',
          '$.sections',
          'Circular branching cycle detected: ' + cycles[c].join(' -> ')
        )
      );
    }

    // 9. Unreachable section warning
    var unreachable = findUnreachableSections(doc.sections);
    for (var u = 0; u < unreachable.length; u++) {
      warnings.push(
        makeIssue(
          'BIZ_UNREACHABLE_SECTION',
          'BUSINESS_RULE',
          'WARNING',
          '$.sections',
          'Section "' + unreachable[u] + '" is not reachable from the initial section.'
        )
      );
    }

    return {
      valid: errors.length === 0,
      errors: errors,
      warnings: warnings,
      summary: {
        sectionCount: doc.sections.length,
        questionCount: Object.keys(fieldCodes).length,
        cycleCount: cycles.length,
        unreachableSectionCount: unreachable.length
      }
    };
  }

  /**
   * Combined validator returning clearly separated contract & business-rule results.
   */
  function validateSchema(doc, jsonSchemaDef) {
    var contractResult = jsonSchemaDef ? validateSchemaContract(doc, jsonSchemaDef) : null;
    var businessResult = validateBusinessRules(doc);

    var combinedErrors = [];
    if (contractResult) {
      combinedErrors = combinedErrors.concat(contractResult.errors);
    }
    combinedErrors = combinedErrors.concat(businessResult.errors);

    return {
      valid: combinedErrors.length === 0,
      contract: contractResult,
      businessRules: businessResult,
      errors: combinedErrors,
      warnings: businessResult.warnings
    };
  }

  return {
    SUPPORTED_QUESTION_TYPES: SUPPORTED_QUESTION_TYPES,
    NATIVE_BRANCH_TYPES: NATIVE_BRANCH_TYPES,
    CONTRACT_KEYWORDS_IMPLEMENTED: CONTRACT_KEYWORDS_IMPLEMENTED,
    CONTRACT_KEYWORDS_NOT_IMPLEMENTED: CONTRACT_KEYWORDS_NOT_IMPLEMENTED,
    validateSchemaContract: validateSchemaContract,
    detectCircularBranching: detectCircularBranching,
    findUnreachableSections: findUnreachableSections,
    validateBusinessRules: validateBusinessRules,
    validateSchema: validateSchema
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSASchemaValidator;
}
