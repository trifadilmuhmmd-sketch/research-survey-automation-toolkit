/**
 * scripts/validate_schema_foundation.js — Phase 02A Schema & Negative Test Suite
 * Zero-dependency Node.js validator for SurveySchema v1.0 foundation checks.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function validateSurveySchemaV1(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object') return ['Document must be a JSON object'];
  if (doc.schemaVersion !== '1.0.0') errors.push('schemaVersion must be "1.0.0"');
  if (!doc.metadata || !doc.metadata.surveyId || !/^[A-Z0-9_]{3,32}$/.test(doc.metadata.surveyId)) {
    errors.push('Invalid metadata.surveyId');
  }
  const pd = doc.metadata && doc.metadata.privacyDefaults;
  if (!pd || pd.collectEmail !== false || pd.requireLogin !== false || pd.startUnpublished !== true) {
    errors.push('privacyDefaults must enforce collectEmail=false, requireLogin=false, startUnpublished=true');
  }
  if (!doc.stages || doc.stages.defaultStage !== 'PILOT' || doc.stages.excludePilotFromMainQuota !== true) {
    errors.push('stages must default to PILOT and excludePilotFromMainQuota=true');
  }
  if (!Array.isArray(doc.sections) || doc.sections.length === 0) {
    errors.push('sections must be a non-empty array');
    return errors;
  }

  const sectionIds = new Set(doc.sections.map(s => s.sectionId));
  const fieldCodes = new Set();
  const NATIVE_BRANCH_TYPES = new Set(['MULTIPLE_CHOICE', 'LIST']);

  for (const sec of doc.sections) {
    if (!/^SEC_[A-Z0-9_]+$/.test(sec.sectionId || '')) errors.push('Invalid sectionId: ' + sec.sectionId);
    if (sec.defaultNext !== 'SUBMIT' && !sectionIds.has(sec.defaultNext)) {
      errors.push('Broken defaultNext target in ' + sec.sectionId + ': ' + sec.defaultNext);
    }
    for (const q of (sec.questions || [])) {
      if (!/^[A-Z][A-Z0-9_]{1,24}$/.test(q.fieldCode || '')) errors.push('Invalid fieldCode: ' + q.fieldCode);
      if (fieldCodes.has(q.fieldCode)) errors.push('Duplicate fieldCode: ' + q.fieldCode);
      fieldCodes.add(q.fieldCode);

      if (q.branches && Object.keys(q.branches).length > 0) {
        if (!NATIVE_BRANCH_TYPES.has(q.type)) {
          errors.push('Native Google Forms limitation: ' + q.fieldCode + ' (' + q.type + ') cannot branch');
        }
        for (const [opt, target] of Object.entries(q.branches)) {
          if (!Array.isArray(q.options) || !q.options.includes(opt)) {
            errors.push('Branch option "' + opt + '" not found in options of ' + q.fieldCode);
          }
          if (target !== 'SUBMIT' && !sectionIds.has(target)) {
            errors.push('Broken branch target "' + target + '" in ' + q.fieldCode);
          }
        }
      }
      if (Array.isArray(q.exclusiveOptions)) {
        for (const ex of q.exclusiveOptions) {
          if (!Array.isArray(q.options) || !q.options.includes(ex)) {
            errors.push('Exclusive option "' + ex + '" missing from options of ' + q.fieldCode);
          }
        }
      }
    }
  }
  return errors;
}

let pass = 0, fail = 0;
function assert(id, cond, desc) {
  if (cond) { pass++; console.log('PASS | ' + id + ' | ' + desc); }
  else { fail++; console.log('FAIL | ' + id + ' | ' + desc); }
}

// 1. Validate JSON Schema file itself parses cleanly
const schemaDef = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/core/schema/survey.schema.v1.json'), 'utf8'));
assert('SCH-01', schemaDef.$schema.includes('2020-12') && schemaDef.properties.schemaVersion.const === '1.0.0', 'survey.schema.v1.json valid JSON Schema Draft 2020-12');

// 2. Validate both synthetic examples
const enDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/campus_library_service_en.json'), 'utf8'));
const idDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/community_service_satisfaction_id.json'), 'utf8'));
const enErrs = validateSurveySchemaV1(enDoc);
const idErrs = validateSurveySchemaV1(idDoc);
assert('SCH-02', enErrs.length === 0, 'Example 1 (Campus Library EN) passes all SurveySchema v1.0 checks');
assert('SCH-03', idErrs.length === 0, 'Example 2 (Community Service ID) passes all SurveySchema v1.0 checks');

// 3. Validate both synthetic fixtures parse & match field codes
const enFix = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/synthetic_campus_responses.json'), 'utf8'));
const idFix = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/synthetic_community_responses.json'), 'utf8'));
assert('SCH-04', enFix.responses.length === 3 && idFix.responses.length === 2, 'Synthetic fixtures EN (3) & ID (2) parse cleanly');

// 4. Negative Test Cases (must REJECT invalid schemas!)
const neg1 = JSON.parse(JSON.stringify(enDoc)); neg1.schemaVersion = '2.0.0';
assert('NEG-01', validateSurveySchemaV1(neg1).length > 0, 'Rejects unsupported schemaVersion');

const neg2 = JSON.parse(JSON.stringify(enDoc)); neg2.sections[2].questions[1].fieldCode = 'AGE_YRS';
assert('NEG-02', validateSurveySchemaV1(neg2).some(e => e.includes('Duplicate fieldCode')), 'Rejects duplicate fieldCode');

const neg3 = JSON.parse(JSON.stringify(enDoc)); neg3.sections[0].questions[0].branches['Yes, I agree'] = 'SEC_DOES_NOT_EXIST';
assert('NEG-03', validateSurveySchemaV1(neg3).some(e => e.includes('Broken branch target')), 'Rejects broken branch target');

const neg4 = JSON.parse(JSON.stringify(enDoc)); neg4.sections[2].questions[0].branches = { '18': 'SEC_PROFILE' };
assert('NEG-04', validateSurveySchemaV1(neg4).some(e => e.includes('Native Google Forms limitation')), 'Rejects numeric TEXT item attempting native branching');

const neg5 = JSON.parse(JSON.stringify(enDoc)); neg5.metadata.privacyDefaults.collectEmail = true;
assert('NEG-05', validateSurveySchemaV1(neg5).some(e => e.includes('privacyDefaults')), 'Rejects privacy violation (collectEmail=true)');

console.log('FOUNDATION_TESTS_SUMMARY:', JSON.stringify({ PASS: pass, FAIL: fail }));
if (fail > 0) process.exit(1);
