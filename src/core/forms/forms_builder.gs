/**
 * src/core/forms/forms_builder.gs — Schema-Driven Google Forms Builder (Phase 03A)
 * Pure JavaScript compatible with Google Apps Script V8 and Node.js offline mock runtime.
 *
 * Responsibilities:
 * - Builds multi-section Google Forms from SurveySchema v1.0
 * - Supports TEXT, PARAGRAPH_TEXT, MULTIPLE_CHOICE, CHECKBOX, LIST, SCALE, DATE
 * - Compiles native conditional branching & PageBreakItem.setGoToPage() true GAS semantics
 * - Enforces secure defaults (unpublished, acceptingResponses=false, collectEmail=false,
 *   requireLogin=false where supported, isQuiz=false, allowResponseEdits=false, shuffle=false)
 * - Captures immutable { itemId -> fieldCode } and { itemId -> itemType } mappings
 * - Tracks instrumentVersion, schemaVersion, stage (PILOT/MAIN), and EN/ID i18n
 *
 * DISCLAIMER: Offline execution against mock FormApp does NOT prove live Google Forms API behavior.
 */

var RSAFormsBuilder = (function () {
  'use strict';

  function resolveDep(globalName, nodePath) {
    if (typeof globalThis !== 'undefined' && globalThis[globalName]) return globalThis[globalName];
    if (typeof require === 'function' && nodePath) return require(nodePath);
    return null;
  }

  function resolveNavigationTarget(targetId, pageBreakBySectionId, FormAppApi) {
    if (!targetId || targetId === 'SUBMIT') {
      return FormAppApi.PageNavigationType.SUBMIT;
    }
    if (pageBreakBySectionId[targetId]) {
      return pageBreakBySectionId[targetId];
    }
    return FormAppApi.PageNavigationType.CONTINUE;
  }

  function applySecureDefaults(form, warnings) {
    if (typeof form.setPublished === 'function') {
      form.setPublished(false);
    }
    if (typeof form.setAcceptingResponses === 'function') {
      form.setAcceptingResponses(false);
    }
    if (typeof form.setCollectEmail === 'function') {
      form.setCollectEmail(false);
    }
    if (typeof form.setRequireLogin === 'function') {
      try {
        form.setRequireLogin(false);
      } catch (e) {
        warnings.push({
          code: 'FORMS_REQUIRE_LOGIN_UNSUPPORTED',
          message: 'setRequireLogin(false) could not be applied under current account policy.'
        });
      }
    }
    if (typeof form.setIsQuiz === 'function') {
      form.setIsQuiz(false);
    }
    if (typeof form.setAllowResponseEdits === 'function') {
      form.setAllowResponseEdits(false);
    }
    if (typeof form.setShuffleQuestions === 'function') {
      form.setShuffleQuestions(false);
    }
    if (typeof form.setPublishingSummary === 'function') {
      form.setPublishingSummary(false);
    }
    if (typeof form.setProgressBar === 'function') {
      form.setProgressBar(true);
    }
  }

  function applyTextValidation(item, question, FormAppApi) {
    if (!question.validation || !FormAppApi || typeof FormAppApi.createTextValidation !== 'function') {
      return;
    }
    var val = question.validation;
    if (val.kind === 'INTEGER_RANGE' && typeof val.min === 'number' && typeof val.max === 'number') {
      var vBuilder = FormAppApi.createTextValidation().requireNumberBetween(val.min, val.max);
      if (val.errorText) vBuilder.setHelpText(val.errorText);
      if (typeof item.setValidation === 'function') {
        item.setValidation(vBuilder.build());
      }
    } else if (val.kind === 'REGEX' && typeof val.pattern === 'string') {
      var rxBuilder = FormAppApi.createTextValidation().requireTextMatchesPattern(val.pattern);
      if (val.errorText) rxBuilder.setHelpText(val.errorText);
      if (typeof item.setValidation === 'function') {
        item.setValidation(rxBuilder.build());
      }
    }
  }

  /**
   * Builds a Google Form from a validated SurveySchema v1.0 document.
   *
   * @param {Object} schema - SurveySchema v1.0 object
   * @param {Object} options - { stage, locale, formApp, scriptProperties, schemaValidator, configEngine }
   */
  function buildForm(schema, options) {
    var opts = options || {};
    var FormAppApi = opts.formApp || (typeof FormApp !== 'undefined' ? FormApp : null);
    if (!FormAppApi) {
      throw new Error('FORMS_API_UNAVAILABLE: FormApp runtime or mock is required.');
    }

    var ConfigEngine = opts.configEngine || resolveDep('RSAConfig', '../config/config_engine.gs');
    var SchemaValidator = opts.schemaValidator || resolveDep('RSASchemaValidator', '../schema/schema_validator.gs');

    // 1. Pre-flight Schema Validation (Fail-Fast)
    if (SchemaValidator) {
      var valRes = SchemaValidator.validateBusinessRules(schema);
      if (!valRes.valid) {
        var err = new Error('FORMS_SCHEMA_INVALID: Cannot build form due to ' + valRes.errors.length + ' schema error(s).');
        err.schemaErrors = valRes.errors;
        throw err;
      }
    }

    var stage = opts.stage || (schema.stages && schema.stages.defaultStage) || 'PILOT';
    if (ConfigEngine && !ConfigEngine.isValidStage(stage)) {
      throw new Error('FORMS_INVALID_STAGE: Stage must be PILOT or MAIN.');
    }

    var locale = opts.locale || (schema.metadata && schema.metadata.defaultLocale) || 'en';
    var warnings = [];
    var stageBanner = ConfigEngine
      ? ConfigEngine.getLabel(locale, stage === 'PILOT' ? 'pilotBanner' : 'mainBanner')
      : (stage + ' STAGE');

    var versionTag = 'v' + String(schema.metadata.instrumentVersion || '1.0.0');
    var formTitle = '[' + stage + ' ' + versionTag + '] ' + schema.metadata.title;
    var formDescription = stageBanner + '\n\n' + (schema.metadata.description || '');

    // 2. Create Form UNPUBLISHED (false) & enforce secure defaults
    var form = FormAppApi.create(formTitle, false);
    form.setDescription(formDescription);
    applySecureDefaults(form, warnings);

    // 3. Pass 1: Create Sections & Question Items
    var sections = schema.sections || [];
    var pageBreakBySectionId = {};
    var sectionIndexById = {};
    var itemByFieldCode = {};
    var itemIdToFieldCode = {};
    var fieldCodeToItemId = {};
    var itemIdToType = {};
    var itemMapRows = [];

    for (var sIdx = 0; sIdx < sections.length; sIdx++) {
      var sec = sections[sIdx];
      sectionIndexById[sec.sectionId] = sIdx;

      // Section 0 lives on the initial form page; Section >= 1 starts with a PageBreakItem
      if (sIdx > 0) {
        var pb = form.addPageBreakItem().setTitle(sec.title);
        if (sec.description) pb.setHelpText(sec.description);
        pageBreakBySectionId[sec.sectionId] = pb;
      }

      var qs = sec.questions || [];
      for (var qIdx = 0; qIdx < qs.length; qIdx++) {
        var q = qs[qIdx];
        var item = null;

        if (q.type === 'MULTIPLE_CHOICE') {
          item = form.addMultipleChoiceItem();
        } else if (q.type === 'CHECKBOX') {
          item = form.addCheckboxItem();
        } else if (q.type === 'LIST') {
          item = form.addListItem();
        } else if (q.type === 'SCALE') {
          item = form.addScaleItem();
          if (q.scaleBounds) {
            item.setBounds(q.scaleBounds.min, q.scaleBounds.max);
            if (q.scaleBounds.minLabel || q.scaleBounds.maxLabel) {
              item.setLabels(q.scaleBounds.minLabel || '', q.scaleBounds.maxLabel || '');
            }
          }
        } else if (q.type === 'TEXT') {
          item = form.addTextItem();
          applyTextValidation(item, q, FormAppApi);
        } else if (q.type === 'PARAGRAPH_TEXT') {
          item = form.addParagraphTextItem();
        } else if (q.type === 'DATE') {
          item = form.addDateItem();
        } else {
          throw new Error('FORMS_UNSUPPORTED_ITEM_TYPE: ' + String(q.type));
        }

        item.setTitle(q.title);
        if (q.helpText) item.setHelpText(q.helpText);
        item.setRequired(Boolean(q.required));

        if (q.type === 'CHECKBOX' && Array.isArray(q.options)) {
          var cbChoices = [];
          for (var c = 0; c < q.options.length; c++) {
            cbChoices.push(item.createChoice(q.options[c]));
          }
          item.setChoices(cbChoices);
          if (q.allowOther === true && typeof item.showOtherOption === 'function') {
            item.showOtherOption(true);
          }
        }

        var itemId = String(item.getId());
        itemByFieldCode[q.fieldCode] = { item: item, question: q, sectionId: sec.sectionId };
        itemIdToFieldCode[itemId] = q.fieldCode;
        fieldCodeToItemId[q.fieldCode] = itemId;
        itemIdToType[itemId] = q.type;
        itemMapRows.push({
          itemId: itemId,
          fieldCode: q.fieldCode,
          sectionId: sec.sectionId,
          itemType: q.type,
          role: q.role || 'UNSPECIFIED',
          required: Boolean(q.required),
          instrumentVersion: schema.metadata.instrumentVersion
        });
      }
    }

    // 4. Pass 2: Wire Conditional Branching & PageBreak Exit Transitions
    // True Google Forms PageBreak semantics:
    // pageBreak[k].setGoToPage(target) governs the default exit of section[k - 1] (BEFORE the break).
    var branchingTransitions = [];
    for (var bIdx = 1; bIdx < sections.length; bIdx++) {
      var prevSec = sections[bIdx - 1];
      var currSec = sections[bIdx];
      var breakItem = pageBreakBySectionId[currSec.sectionId];
      if (breakItem && prevSec.defaultNext) {
        var exitTarget = resolveNavigationTarget(prevSec.defaultNext, pageBreakBySectionId, FormAppApi);
        breakItem.setGoToPage(exitTarget);
        branchingTransitions.push({
          fromSection: prevSec.sectionId,
          viaPageBreakOf: currSec.sectionId,
          defaultNext: prevSec.defaultNext
        });
      }
    }

    // Wire choice-level branches on MULTIPLE_CHOICE and LIST items
    var fieldKeys = Object.keys(itemByFieldCode);
    for (var fk = 0; fk < fieldKeys.length; fk++) {
      var entry = itemByFieldCode[fieldKeys[fk]];
      var qObj = entry.question;
      var qItem = entry.item;

      if ((qObj.type === 'MULTIPLE_CHOICE' || qObj.type === 'LIST') && Array.isArray(qObj.options)) {
        var choices = [];
        for (var o = 0; o < qObj.options.length; o++) {
          var optText = qObj.options[o];
          if (qObj.branches && Object.prototype.hasOwnProperty.call(qObj.branches, optText)) {
            var targetSecId = qObj.branches[optText];
            var navTarget = resolveNavigationTarget(targetSecId, pageBreakBySectionId, FormAppApi);
            choices.push(qItem.createChoice(optText, navTarget));
            branchingTransitions.push({
              fromField: qObj.fieldCode,
              option: optText,
              target: targetSecId
            });
          } else {
            choices.push(qItem.createChoice(optText));
          }
        }
        qItem.setChoices(choices);
        if (qObj.type === 'MULTIPLE_CHOICE' && qObj.allowOther === true && typeof qItem.showOtherOption === 'function') {
          qItem.showOtherOption(true);
        }
      }
    }

    // 5. Persist stage-namespaced bindings if ScriptProperties supplied
    var nsPrefix = (schema.stages && schema.stages.propertyNamespacePrefix) || 'RSA_';
    var formId = form.getId();
    if (opts.scriptProperties && ConfigEngine) {
      opts.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'FORM_ID'), formId);
      opts.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ITEM_ID_MAP'), JSON.stringify(itemIdToFieldCode));
      opts.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'ITEM_TYPE_MAP'), JSON.stringify(itemIdToType));
      opts.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'INSTRUMENT_VERSION'), String(schema.metadata.instrumentVersion));
      opts.scriptProperties.setProperty(ConfigEngine.buildNamespacedKey(nsPrefix, stage, 'SCHEMA_VERSION'), String(schema.schemaVersion));
    }

    return {
      formId: formId,
      form: form,
      stage: stage,
      locale: locale,
      surveyId: schema.metadata.surveyId,
      instrumentVersion: schema.metadata.instrumentVersion,
      schemaVersion: schema.schemaVersion,
      sectionCount: sections.length,
      questionCount: itemMapRows.length,
      itemIdToFieldCode: itemIdToFieldCode,
      fieldCodeToItemId: fieldCodeToItemId,
      itemIdToType: itemIdToType,
      itemMapRows: itemMapRows,
      branchingTransitions: branchingTransitions,
      warnings: warnings,
      liveVerified: false
    };
  }

  return {
    buildForm: buildForm,
    applySecureDefaults: applySecureDefaults
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = RSAFormsBuilder;
}
