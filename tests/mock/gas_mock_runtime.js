/**
 * tests/mock/gas_mock_runtime.js — Expanded Generic Offline Mock Runtime for Google Apps Script (Phase 03A)
 * Built independently from scratch with ZERO external dependencies and ZERO live Google access.
 *
 * IMPORTANT DISCLAIMER:
 * Passing tests against this offline mock runtime does NOT constitute proof of live
 * Google Apps Script (GAS) compatibility. Live Google Forms / Google Sheets execution
 * must still be verified independently in a real Google Workspace environment in Phase 03B+.
 *
 * DOCUMENTED DIFFERENCES BETWEEN THIS MOCK AND LIVE GOOGLE APPS SCRIPT:
 * 1. Execution Quota: GAS enforces a 6-minute execution limit per run; this mock runs instantaneously.
 * 2. Locking: GAS LockService coordinates across distributed Google servers; this mock simulates single-process lock contention.
 * 3. Formula Evaluation: Live Google Sheets evaluates full spreadsheet formulas with regional parsers;
 *    this mock only simulates basic formula syntax/separator mismatch (#ERROR!) and formula-injection detection.
 * 4. FormApp.setRequireLogin: In live GAS, setRequireLogin(false) only applies cleanly on non-Workspace or
 *    domain-permitted accounts and can throw or behave differently under strict Workspace admin policies.
 * 5. FormApp.create(title, isPublished): In live GAS, publishing controls changed across Forms API versions;
 *    this mock models both isPublished=false and setAcceptingResponses(false) locally.
 * 6. Drive Permissions & ACLs: Live Sheets/Forms inherit Google Drive sharing policies; this mock has no Drive ACL model.
 * 7. PropertiesService Size Limits: Live GAS enforces ~9KB per property / ~500KB total; this mock tracks byte size warnings only.
 */

'use strict';

const crypto = require('crypto');

const MOCK_VS_LIVE_DIFFERENCES = Object.freeze([
  'No 6-minute GAS execution timeout enforcement in offline mock.',
  'Single-process LockService simulation (not distributed Google cloud locking).',
  'Simplified formula separator check only (not full Google Sheets calculation engine).',
  'FormApp.setRequireLogin and publishing behavior vary under Google Workspace domain policies.',
  'No real Google Drive ACL, OAuth consent screen, or trigger quota enforcement.',
  'No real network latency or transient Google API HTTP 429/503 retries.'
]);

function createMockRuntime(options) {
  const opts = options || {};
  const failureHooks = {};
  const invocationCounts = {};
  let idCounter = 1000;

  function nextId(prefix) {
    idCounter += 1;
    return (prefix || 'MOCK') + '_' + idCounter;
  }

  function recordCall(opName) {
    invocationCounts[opName] = (invocationCounts[opName] || 0) + 1;
    const hook = failureHooks[opName];
    if (!hook) return;

    if (hook.mode === 'ALWAYS') {
      throw new Error(hook.errorMessage || ('MOCK_INJECTED_FAILURE: ' + opName));
    }
    if (hook.mode === 'ONCE' && !hook.triggered) {
      hook.triggered = true;
      throw new Error(hook.errorMessage || ('MOCK_INJECTED_FAILURE_ONCE: ' + opName));
    }
    if (hook.mode === 'AFTER_N' && invocationCounts[opName] > (hook.afterN || 0)) {
      throw new Error(hook.errorMessage || ('MOCK_INJECTED_FAILURE_AFTER_N: ' + opName));
    }
  }

  function injectFailure(opName, config) {
    const cfg = config || {};
    failureHooks[opName] = {
      mode: cfg.mode || 'ONCE',
      afterN: typeof cfg.afterN === 'number' ? cfg.afterN : 0,
      errorMessage: cfg.errorMessage || ('Injected failure on ' + opName),
      triggered: false
    };
  }

  function clearFailures() {
    Object.keys(failureHooks).forEach(function (k) { delete failureHooks[k]; });
  }

  // -------------------------------------------------------------------------
  // 1. Logger
  // -------------------------------------------------------------------------
  const logEntries = [];
  const Logger = {
    log: function () {
      recordCall('Logger.log');
      const args = Array.prototype.slice.call(arguments);
      let msg;
      if (args.length === 1) {
        msg = typeof args[0] === 'string' ? args[0] : JSON.stringify(args[0]);
      } else {
        let fmt = String(args[0]);
        let argIdx = 1;
        msg = fmt.replace(/%[sdifj]/g, function () {
          return argIdx < args.length ? String(args[argIdx++]) : '';
        });
      }
      logEntries.push({ timestamp: new Date().toISOString(), message: msg });
      return Logger;
    },
    getLog: function () {
      return logEntries.map(function (e) { return e.message; }).join('\n');
    },
    getEntries: function () {
      return logEntries.slice();
    },
    clear: function () {
      logEntries.length = 0;
    }
  };

  // -------------------------------------------------------------------------
  // 2. PropertiesService
  // -------------------------------------------------------------------------
  function createPropertyStore(scopeName) {
    const store = Object.create(null);
    return {
      getProperty: function (key) {
        recordCall('PropertiesService.' + scopeName + '.getProperty');
        return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
      },
      setProperty: function (key, value) {
        recordCall('PropertiesService.setProperty');
        recordCall('PropertiesService.' + scopeName + '.setProperty');
        recordCall('PropertiesService.setProperty.' + String(key));
        store[String(key)] = String(value);
        return this;
      },
      setProperties: function (props, deleteAllOthers) {
        recordCall('PropertiesService.setProperties');
        if (deleteAllOthers) {
          Object.keys(store).forEach(function (k) { delete store[k]; });
        }
        Object.keys(props || {}).forEach(function (k) {
          recordCall('PropertiesService.setProperty.' + String(k));
          store[String(k)] = String(props[k]);
        });
        return this;
      },
      deleteProperty: function (key) {
        recordCall('PropertiesService.deleteProperty');
        delete store[String(key)];
        return this;
      },
      deleteAllProperties: function () {
        recordCall('PropertiesService.deleteAllProperties');
        Object.keys(store).forEach(function (k) { delete store[k]; });
        return this;
      },
      getProperties: function () {
        recordCall('PropertiesService.getProperties');
        return Object.assign({}, store);
      },
      getKeys: function () {
        return Object.keys(store);
      }
    };
  }

  const scriptProps = createPropertyStore('script');
  const documentProps = createPropertyStore('document');
  const userProps = createPropertyStore('user');

  const PropertiesService = {
    getScriptProperties: function () { return scriptProps; },
    getDocumentProperties: function () { return documentProps; },
    getUserProperties: function () { return userProps; }
  };

  // -------------------------------------------------------------------------
  // 3. LockService
  // -------------------------------------------------------------------------
  function createLock(lockName) {
    let locked = false;
    let busySimulation = false;
    return {
      _setBusy: function (isBusy) { busySimulation = Boolean(isBusy); },
      tryLock: function (timeoutInMillis) {
        recordCall('LockService.tryLock');
        if (busySimulation || locked) {
          return false;
        }
        if (failureHooks['LockService.busy'] && failureHooks['LockService.busy'].mode === 'ALWAYS') {
          return false;
        }
        if (failureHooks['LockService.busy'] && failureHooks['LockService.busy'].mode === 'ONCE' && !failureHooks['LockService.busy'].triggered) {
          failureHooks['LockService.busy'].triggered = true;
          return false;
        }
        locked = true;
        return true;
      },
      waitLock: function (timeoutInMillis) {
        recordCall('LockService.waitLock');
        if (!this.tryLock(timeoutInMillis)) {
          throw new Error('Could not obtain lock (' + lockName + ') within ' + timeoutInMillis + 'ms.');
        }
      },
      hasLock: function () { return locked; },
      releaseLock: function () {
        recordCall('LockService.releaseLock');
        locked = false;
      }
    };
  }

  const scriptLock = createLock('script');
  const documentLock = createLock('document');
  const userLock = createLock('user');

  const LockService = {
    getScriptLock: function () { return scriptLock; },
    getDocumentLock: function () { return documentLock; },
    getUserLock: function () { return userLock; }
  };

  // -------------------------------------------------------------------------
  // 4. SpreadsheetApp
  // -------------------------------------------------------------------------
  const spreadsheetsById = Object.create(null);
  let activeSpreadsheet = null;

  function createDataValidationBuilder() {
    const spec = { kind: 'NONE', values: null, min: null, max: null, allowInvalid: true };
    const builder = {
      requireValueInList: function (values, showDropdown) {
        spec.kind = 'VALUE_IN_LIST';
        spec.values = Array.isArray(values) ? values.slice() : [];
        spec.showDropdown = showDropdown !== false;
        return builder;
      },
      requireNumberBetween: function (start, end) {
        spec.kind = 'NUMBER_BETWEEN';
        spec.min = start;
        spec.max = end;
        return builder;
      },
      setAllowInvalid: function (allow) {
        spec.allowInvalid = Boolean(allow);
        return builder;
      },
      build: function () {
        return Object.assign({}, spec);
      }
    };
    return builder;
  }

  function evaluateMockCellInput(rawVal, spreadsheetLocale) {
    if (typeof rawVal !== 'string') {
      return { displayValue: rawVal, formula: '', isExecutedFormula: false };
    }
    // Leading single-quote escapes text in Google Sheets (neutralizes formula injection!)
    if (rawVal.length > 0 && rawVal.charAt(0) === "'") {
      return { displayValue: rawVal.slice(1), formula: '', isExecutedFormula: false, escapedText: true };
    }
    // Unescaped leading '=' is treated as a formula by Google Sheets
    if (rawVal.length > 0 && rawVal.charAt(0) === '=') {
      const expectsSemicolon = spreadsheetLocale === 'id_ID' || spreadsheetLocale === 'de_DE' || spreadsheetLocale === 'fr_FR';
      // Simple separator mismatch check for multi-arg formulas like IF(a,b,c) vs IF(a;b;c)
      const insideParens = /\(([^()]+)\)/.exec(rawVal);
      let evalVal = rawVal;
      if (insideParens) {
        const argsStr = insideParens[1];
        if (expectsSemicolon && argsStr.indexOf(',') !== -1 && argsStr.indexOf(';') === -1) {
          evalVal = '#ERROR!';
        } else if (!expectsSemicolon && argsStr.indexOf(';') !== -1 && argsStr.indexOf(',') === -1) {
          evalVal = '#ERROR!';
        }
      }
      return { displayValue: evalVal, formula: rawVal, isExecutedFormula: true };
    }
    return { displayValue: rawVal, formula: '', isExecutedFormula: false };
  }

  function createMockSheet(name, getLocaleFn) {
    let sheetName = String(name || 'Sheet1');
    const grid = [];
    const formulaGrid = [];
    const numberFormats = {};
    const validations = {};
    const protections = [];
    let frozenRows = 0;

    function ensureSize(maxRow, maxCol) {
      while (grid.length < maxRow) {
        grid.push([]);
        formulaGrid.push([]);
      }
      for (let r = 0; r < grid.length; r++) {
        while (grid[r].length < maxCol) grid[r].push('');
        while (formulaGrid[r].length < maxCol) formulaGrid[r].push('');
      }
    }

    function writeCell(r, c, val) {
      const evaluated = evaluateMockCellInput(val, getLocaleFn());
      grid[r][c] = evaluated.displayValue;
      formulaGrid[r][c] = evaluated.formula;
    }

    const sheet = {
      getName: function () { return sheetName; },
      setName: function (n) { sheetName = String(n); return sheet; },
      getLastRow: function () { return grid.length; },
      getLastColumn: function () {
        let maxC = 0;
        for (let r = 0; r < grid.length; r++) {
          if (grid[r].length > maxC) maxC = grid[r].length;
        }
        return maxC;
      },
      setFrozenRows: function (n) { frozenRows = Number(n) || 0; return sheet; },
      getFrozenRows: function () { return frozenRows; },
      autoResizeColumn: function () { return sheet; },
      protect: function () {
        const prot = {
          description: '',
          warningOnly: false,
          setDescription: function (d) { this.description = String(d); return this; },
          getDescription: function () { return this.description; },
          setWarningOnly: function (w) { this.warningOnly = Boolean(w); return this; },
          isWarningOnly: function () { return this.warningOnly; }
        };
        protections.push(prot);
        return prot;
      },
      getProtections: function () { return protections.slice(); },
      appendRow: function (rowContents) {
        recordCall('SpreadsheetApp.appendRow');
        recordCall('SpreadsheetApp.appendRow.' + sheetName);
        const arr = Array.isArray(rowContents) ? rowContents : [rowContents];
        const rowIndex = grid.length;
        ensureSize(rowIndex + 1, Math.max(this.getLastColumn(), arr.length));
        for (let c = 0; c < arr.length; c++) {
          writeCell(rowIndex, c, arr[c]);
        }
        return sheet;
      },
      getDataRange: function () {
        return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn()));
      },
      getRange: function (row, col, numRows, numCols) {
        const r0 = row - 1;
        const c0 = col - 1;
        const rCount = numRows || 1;
        const cCount = numCols || 1;
        const range = {
          getValues: function () {
            recordCall('SpreadsheetApp.getValues');
            const out = [];
            for (let r = 0; r < rCount; r++) {
              const rowArr = [];
              for (let c = 0; c < cCount; c++) {
                rowArr.push(grid[r0 + r] && grid[r0 + r][c0 + c] !== undefined ? grid[r0 + r][c0 + c] : '');
              }
              out.push(rowArr);
            }
            return out;
          },
          getValue: function () {
            return this.getValues()[0][0];
          },
          getFormulas: function () {
            const out = [];
            for (let r = 0; r < rCount; r++) {
              const rowArr = [];
              for (let c = 0; c < cCount; c++) {
                rowArr.push(formulaGrid[r0 + r] && formulaGrid[r0 + r][c0 + c] !== undefined ? formulaGrid[r0 + r][c0 + c] : '');
              }
              out.push(rowArr);
            }
            return out;
          },
          getFormula: function () {
            return this.getFormulas()[0][0];
          },
          setValues: function (values2d) {
            recordCall('SpreadsheetApp.setValues');
            recordCall('SpreadsheetApp.setValues.' + sheetName);
            if (!Array.isArray(values2d) || values2d.length !== rCount) {
              throw new Error('Range row count mismatch in setValues.');
            }
            ensureSize(r0 + rCount, c0 + cCount);
            for (let r = 0; r < rCount; r++) {
              if (!Array.isArray(values2d[r]) || values2d[r].length !== cCount) {
                throw new Error('Range column count mismatch in setValues.');
              }
              for (let c = 0; c < cCount; c++) {
                writeCell(r0 + r, c0 + c, values2d[r][c]);
              }
            }
            return range;
          },
          setValue: function (val) {
            return this.setValues([[val]]);
          },
          setFormula: function (formulaStr) {
            return this.setValues([[String(formulaStr)]]);
          },
          setFormulas: function (formulas2d) {
            return this.setValues(formulas2d);
          },
          setNumberFormat: function (fmt) {
            for (let r = 0; r < rCount; r++) {
              for (let c = 0; c < cCount; c++) {
                numberFormats[(r0 + r) + ':' + (c0 + c)] = String(fmt);
              }
            }
            return range;
          },
          getNumberFormat: function () {
            return numberFormats[r0 + ':' + c0] || '';
          },
          setDataValidation: function (rule) {
            for (let r = 0; r < rCount; r++) {
              for (let c = 0; c < cCount; c++) {
                validations[(r0 + r) + ':' + (c0 + c)] = rule;
              }
            }
            return range;
          },
          getDataValidation: function () {
            return validations[r0 + ':' + c0] || null;
          },
          setFontWeight: function () { return range; },
          clearContent: function () {
            for (let r = 0; r < rCount; r++) {
              for (let c = 0; c < cCount; c++) {
                if (grid[r0 + r]) grid[r0 + r][c0 + c] = '';
                if (formulaGrid[r0 + r]) formulaGrid[r0 + r][c0 + c] = '';
              }
            }
            return range;
          }
        };
        return range;
      },
      clear: function () {
        grid.length = 0;
        formulaGrid.length = 0;
        return sheet;
      }
    };
    return sheet;
  }

  function createMockSpreadsheet(name) {
    const id = nextId('MOCK_SS');
    let ssName = String(name || 'Untitled Mock Spreadsheet');
    let locale = opts.spreadsheetLocale || 'en_US';
    let timeZone = opts.spreadsheetTimeZone || 'UTC';
    const getLocaleFn = function () { return locale; };
    const sheets = [createMockSheet('Sheet1', getLocaleFn)];

    const ss = {
      getId: function () { return id; },
      getName: function () { return ssName; },
      getUrl: function () { return 'mock://spreadsheet/' + id; },
      getSpreadsheetLocale: function () { return locale; },
      setSpreadsheetLocale: function (loc) { locale = String(loc); return ss; },
      getSpreadsheetTimeZone: function () { return timeZone; },
      setSpreadsheetTimeZone: function (tz) { timeZone = String(tz); return ss; },
      getSheets: function () { return sheets.slice(); },
      getSheetByName: function (n) {
        for (let i = 0; i < sheets.length; i++) {
          if (sheets[i].getName() === n) return sheets[i];
        }
        return null;
      },
      insertSheet: function (n) {
        recordCall('SpreadsheetApp.insertSheet');
        recordCall('SpreadsheetApp.insertSheet.' + String(n));
        const targetName = n || ('Sheet' + (sheets.length + 1));
        if (this.getSheetByName(targetName)) {
          throw new Error('Sheet already exists: ' + targetName);
        }
        const sh = createMockSheet(targetName, getLocaleFn);
        sheets.push(sh);
        return sh;
      },
      deleteSheet: function (sh) {
        const idx = sheets.indexOf(sh);
        if (idx !== -1) sheets.splice(idx, 1);
      }
    };

    spreadsheetsById[id] = ss;
    activeSpreadsheet = ss;
    return ss;
  }

  const SpreadsheetApp = {
    create: function (name) {
      recordCall('SpreadsheetApp.create');
      return createMockSpreadsheet(name);
    },
    openById: function (id) {
      recordCall('SpreadsheetApp.openById');
      if (!spreadsheetsById[id]) {
        throw new Error('Mock Spreadsheet not found for ID: ' + id);
      }
      return spreadsheetsById[id];
    },
    getActiveSpreadsheet: function () {
      return activeSpreadsheet;
    },
    newDataValidation: function () {
      return createDataValidationBuilder();
    },
    flush: function () {
      recordCall('SpreadsheetApp.flush');
    }
  };

  // -------------------------------------------------------------------------
  // 5. FormApp
  // -------------------------------------------------------------------------
  const formsById = Object.create(null);

  const PageNavigationType = Object.freeze({
    CONTINUE: 'CONTINUE',
    GO_TO_PAGE: 'GO_TO_PAGE',
    RESTART: 'RESTART',
    SUBMIT: 'SUBMIT'
  });

  const ItemType = Object.freeze({
    MULTIPLE_CHOICE: 'MULTIPLE_CHOICE',
    CHECKBOX: 'CHECKBOX',
    SCALE: 'SCALE',
    TEXT: 'TEXT',
    PARAGRAPH_TEXT: 'PARAGRAPH_TEXT',
    LIST: 'LIST',
    PAGE_BREAK: 'PAGE_BREAK',
    DATE: 'DATE'
  });

  function createTextValidationBuilder() {
    const spec = { kind: 'TEXT', rule: null, min: null, max: null, pattern: null, helpText: '' };
    const b = {
      requireWholeNumber: function () { spec.rule = 'WHOLE_NUMBER'; return b; },
      requireNumberBetween: function (min, max) { spec.rule = 'NUMBER_BETWEEN'; spec.min = min; spec.max = max; return b; },
      requireTextMatchesPattern: function (pat) { spec.rule = 'REGEX'; spec.pattern = String(pat); return b; },
      setHelpText: function (txt) { spec.helpText = String(txt); return b; },
      build: function () { return Object.assign({}, spec); }
    };
    return b;
  }

  function createCheckboxValidationBuilder() {
    const spec = { kind: 'CHECKBOX', min: null, max: null, helpText: '' };
    const b = {
      requireSelectAtLeast: function (n) { spec.min = n; return b; },
      requireSelectAtMost: function (n) { spec.max = n; return b; },
      setHelpText: function (txt) { spec.helpText = String(txt); return b; },
      build: function () { return Object.assign({}, spec); }
    };
    return b;
  }

  function createMockItem(type, title) {
    idCounter += 1;
    const id = idCounter;
    let itemTitle = String(title || '');
    let helpText = '';
    let required = false;
    let choices = [];
    let allowOther = false;
    let goToPageTarget = PageNavigationType.CONTINUE;
    let scaleBounds = { min: 1, max: 5, minLabel: '', maxLabel: '' };
    let validationRule = null;

    const item = {
      getId: function () { return id; },
      getType: function () { return type; },
      getTitle: function () { return itemTitle; },
      setTitle: function (t) { itemTitle = String(t); return item; },
      getHelpText: function () { return helpText; },
      setHelpText: function (h) { helpText = String(h); return item; },
      isRequired: function () { return required; },
      setRequired: function (r) { required = Boolean(r); return item; },
      createChoice: function (value, navigationTarget) {
        return {
          getValue: function () { return String(value); },
          getGotoPage: function () { return navigationTarget || null; }
        };
      },
      setChoices: function (arr) { choices = Array.isArray(arr) ? arr.slice() : []; return item; },
      getChoices: function () { return choices.slice(); },
      showOtherOption: function (enabled) { allowOther = Boolean(enabled); return item; },
      hasOtherOption: function () { return allowOther; },
      setBounds: function (lower, upper) { scaleBounds.min = lower; scaleBounds.max = upper; return item; },
      setLabels: function (lower, upper) { scaleBounds.minLabel = lower; scaleBounds.maxLabel = upper; return item; },
      getBounds: function () { return Object.assign({}, scaleBounds); },
      setValidation: function (rule) { validationRule = rule; return item; },
      getValidation: function () { return validationRule; },
      // Typed GAS item casting + ItemResponse factory for Form.createResponse()
      createResponse: function (val) {
        return {
          getItem: function () { return item; },
          getResponse: function () { return val; }
        };
      },
      asMultipleChoiceItem: function () { return item; },
      asCheckboxItem: function () { return item; },
      asScaleItem: function () { return item; },
      asTextItem: function () { return item; },
      asParagraphTextItem: function () { return item; },
      asListItem: function () { return item; },
      asDateItem: function () { return item; },
      // PageBreak semantics: sets exit transition for the section BEFORE this page break
      setGoToPage: function (target) { goToPageTarget = target; return item; },
      getGoToPage: function () { return goToPageTarget; }
    };
    return item;
  }

  function createMockForm(title, isPublished) {
    const id = nextId('MOCK_FORM');
    let formTitle = String(title || 'Untitled Mock Form');
    let description = '';
    let published = isPublished !== undefined ? Boolean(isPublished) : true;
    let acceptingResponses = published;
    let collectEmail = false;
    let requireLogin = false;
    let isQuiz = false;
    let shuffleQuestions = false;
    let allowResponseEdits = false;
    let publishingSummary = false;
    let progressBar = false;
    const items = [];
    const responses = [];

    const form = {
      getId: function () { return id; },
      getTitle: function () { return formTitle; },
      setTitle: function (t) { formTitle = String(t); return form; },
      getDescription: function () { return description; },
      setDescription: function (d) { description = String(d); return form; },
      isPublished: function () { return published; },
      setPublished: function (p) { published = Boolean(p); return form; },
      isAcceptingResponses: function () { return acceptingResponses; },
      setAcceptingResponses: function (a) { acceptingResponses = Boolean(a); return form; },
      setCollectEmail: function (v) { collectEmail = Boolean(v); return form; },
      collectsEmail: function () { return collectEmail; },
      setRequireLogin: function (v) { requireLogin = Boolean(v); return form; },
      requiresLogin: function () { return requireLogin; },
      setIsQuiz: function (v) { isQuiz = Boolean(v); return form; },
      isQuiz: function () { return isQuiz; },
      setShuffleQuestions: function (v) { shuffleQuestions = Boolean(v); return form; },
      getShuffleQuestions: function () { return shuffleQuestions; },
      setAllowResponseEdits: function (v) { allowResponseEdits = Boolean(v); return form; },
      canEditResponse: function () { return allowResponseEdits; },
      setPublishingSummary: function (v) { publishingSummary = Boolean(v); return form; },
      isPublishingSummary: function () { return publishingSummary; },
      setProgressBar: function (v) { progressBar = Boolean(v); return form; },
      hasProgressBar: function () { return progressBar; },
      getPrivacyState: function () {
        return {
          published: published,
          acceptingResponses: acceptingResponses,
          collectEmail: collectEmail,
          requireLogin: requireLogin,
          isQuiz: isQuiz,
          shuffleQuestions: shuffleQuestions,
          allowResponseEdits: allowResponseEdits,
          publishingSummary: publishingSummary,
          progressBar: progressBar
        };
      },
      addMultipleChoiceItem: function () { const it = createMockItem(ItemType.MULTIPLE_CHOICE, ''); items.push(it); return it; },
      addCheckboxItem: function () { const it = createMockItem(ItemType.CHECKBOX, ''); items.push(it); return it; },
      addScaleItem: function () { const it = createMockItem(ItemType.SCALE, ''); items.push(it); return it; },
      addTextItem: function () { const it = createMockItem(ItemType.TEXT, ''); items.push(it); return it; },
      addParagraphTextItem: function () { const it = createMockItem(ItemType.PARAGRAPH_TEXT, ''); items.push(it); return it; },
      addListItem: function () { const it = createMockItem(ItemType.LIST, ''); items.push(it); return it; },
      addDateItem: function () { const it = createMockItem(ItemType.DATE, ''); items.push(it); return it; },
      addPageBreakItem: function () { const it = createMockItem(ItemType.PAGE_BREAK, ''); items.push(it); return it; },
      getItems: function () { return items.slice(); },
      getResponses: function () {
        recordCall('FormApp.getResponses');
        return responses.slice();
      },
      // Live GAS-compatible programmatic FormResponse builder
      createResponse: function () {
        const pendingItemResponses = [];
        const builder = {
          withItemResponse: function (itemResp) {
            if (itemResp) pendingItemResponses.push(itemResp);
            return builder;
          },
          submit: function () {
            recordCall('FormApp.FormResponse.submit');
            if (!published || !acceptingResponses) {
              throw new Error('MOCK_FORM_SUBMIT_BLOCKED: Form is unpublished or not accepting responses.');
            }
            const rid = nextId('MOCK_RESP');
            const ts = new Date();
            const respObj = {
              getId: function () { return rid; },
              getTimestamp: function () { return ts; },
              getItemResponses: function () { return pendingItemResponses.slice(); }
            };
            responses.push(respObj);
            return respObj;
          }
        };
        return builder;
      },
      // Offline test helper: submit a synthetic response into the mock form
      submitSyntheticResponse: function (responseId, timestampIso, itemIdToAnswerMap) {
        const rid = responseId || nextId('MOCK_RESP');
        const ts = timestampIso ? new Date(timestampIso) : new Date();
        const itemResponses = [];
        const keys = Object.keys(itemIdToAnswerMap || {});
        for (let i = 0; i < keys.length; i++) {
          const targetId = Number(keys[i]);
          const matchedItem = items.find(function (it) { return it.getId() === targetId; });
          if (matchedItem) {
            const ansVal = itemIdToAnswerMap[keys[i]];
            itemResponses.push({
              getItem: function () { return matchedItem; },
              getResponse: function () { return ansVal; }
            });
          }
        }
        const respObj = {
          getId: function () { return rid; },
          getTimestamp: function () { return ts; },
          getItemResponses: function () { return itemResponses.slice(); }
        };
        responses.push(respObj);
        return respObj;
      }
    };

    formsById[id] = form;
    return form;
  }

  const FormApp = {
    PageNavigationType: PageNavigationType,
    ItemType: ItemType,
    create: function (title, isPublished) {
      recordCall('FormApp.create');
      return createMockForm(title, isPublished);
    },
    openById: function (id) {
      recordCall('FormApp.openById');
      if (!formsById[id]) {
        throw new Error('Mock Form not found for ID: ' + id);
      }
      return formsById[id];
    },
    createTextValidation: function () {
      return createTextValidationBuilder();
    },
    createCheckboxValidation: function () {
      return createCheckboxValidationBuilder();
    }
  };

  // -------------------------------------------------------------------------
  // 6. Utilities
  // -------------------------------------------------------------------------
  const DigestAlgorithm = Object.freeze({
    SHA_256: 'sha256',
    SHA_1: 'sha1',
    MD5: 'md5'
  });

  let sleepCalls = 0;
  const Utilities = {
    DigestAlgorithm: DigestAlgorithm,
    computeDigest: function (algorithm, value) {
      recordCall('Utilities.computeDigest');
      const alg = algorithm === DigestAlgorithm.SHA_1 ? 'sha1' : (algorithm === DigestAlgorithm.MD5 ? 'md5' : 'sha256');
      const buf = crypto.createHash(alg).update(String(value), 'utf8').digest();
      const signedBytes = [];
      for (let i = 0; i < buf.length; i++) {
        signedBytes.push(buf[i] > 127 ? buf[i] - 256 : buf[i]);
      }
      return signedBytes;
    },
    base64Encode: function (data) {
      recordCall('Utilities.base64Encode');
      return Buffer.from(String(data), 'utf8').toString('base64');
    },
    base64Decode: function (encoded) {
      recordCall('Utilities.base64Decode');
      const buf = Buffer.from(String(encoded), 'base64');
      return Array.prototype.slice.call(buf);
    },
    formatDate: function (dateObj, timeZone, formatStr) {
      recordCall('Utilities.formatDate');
      const dt = dateObj instanceof Date ? dateObj : new Date(dateObj);
      if (isNaN(dt.getTime())) return '';
      const iso = dt.toISOString();
      if (formatStr === 'yyyy-MM-dd') return iso.slice(0, 10);
      if (formatStr === "yyyy-MM-dd'T'HH:mm:ss'Z'") return iso.slice(0, 19) + 'Z';
      return iso;
    },
    getUuid: function () {
      recordCall('Utilities.getUuid');
      return crypto.randomUUID ? crypto.randomUUID() : ('mock-uuid-' + nextId('U'));
    },
    sleep: function (ms) {
      recordCall('Utilities.sleep');
      sleepCalls += 1;
      return ms;
    },
    _getSleepCount: function () { return sleepCalls; }
  };

  return {
    LIVE_COMPATIBILITY_DISCLAIMER: 'OFFLINE_MOCK_ONLY: Passing mock tests does NOT prove live Google Apps Script compatibility.',
    MOCK_VS_LIVE_DIFFERENCES: MOCK_VS_LIVE_DIFFERENCES,
    PropertiesService: PropertiesService,
    LockService: LockService,
    SpreadsheetApp: SpreadsheetApp,
    FormApp: FormApp,
    Utilities: Utilities,
    Logger: Logger,
    injectFailure: injectFailure,
    clearFailures: clearFailures,
    getInvocationCounts: function () { return Object.assign({}, invocationCounts); },
    reset: function () {
      clearFailures();
      Object.keys(invocationCounts).forEach(function (k) { delete invocationCounts[k]; });
      Logger.clear();
      scriptProps.deleteAllProperties();
      documentProps.deleteAllProperties();
      userProps.deleteAllProperties();
      scriptLock.releaseLock();
      documentLock.releaseLock();
      userLock.releaseLock();
      sleepCalls = 0;
    }
  };
}

module.exports = {
  createMockRuntime: createMockRuntime,
  MOCK_VS_LIVE_DIFFERENCES: MOCK_VS_LIVE_DIFFERENCES
};
