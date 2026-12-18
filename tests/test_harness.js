/**
 * tests/test_harness.js — Zero-Dependency Test Harness & .gs Loader for Node.js
 */
'use strict';

const fs = require('fs');
const Module = require('module');

// Enable requiring .gs files directly in Node.js offline tests
if (!Module._extensions['.gs']) {
  Module._extensions['.gs'] = function (mod, filename) {
    const content = fs.readFileSync(filename, 'utf8');
    mod._compile(content, filename);
  };
}

function createSuite(suiteName) {
  const results = [];
  let pass = 0;
  let fail = 0;

  function test(id, description, fn) {
    try {
      fn();
      pass++;
      results.push({ id: id, description: description, status: 'PASS', error: null });
    } catch (err) {
      fail++;
      results.push({ id: id, description: description, status: 'FAIL', error: err && err.message ? err.message : String(err) });
    }
  }

  function assert(condition, message) {
    if (!condition) {
      throw new Error(message || 'Assertion failed');
    }
  }

  function assertEqual(actual, expected, message) {
    if (actual !== expected) {
      throw new Error((message || 'assertEqual failed') + ' (expected: ' + JSON.stringify(expected) + ', actual: ' + JSON.stringify(actual) + ')');
    }
  }

  function assertDeepEqual(actual, expected, message) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
      throw new Error((message || 'assertDeepEqual failed') + ' (expected: ' + b + ', actual: ' + a + ')');
    }
  }

  function assertThrows(fn, expectedSubstring, message) {
    let threw = false;
    let errMsg = '';
    try {
      fn();
    } catch (e) {
      threw = true;
      errMsg = e && e.message ? e.message : String(e);
    }
    if (!threw) {
      throw new Error(message || 'Expected function to throw an error, but it did not.');
    }
    if (expectedSubstring && errMsg.indexOf(expectedSubstring) === -1) {
      throw new Error((message || 'Error message mismatch') + ' (expected substring "' + expectedSubstring + '" in "' + errMsg + '")');
    }
  }

  function summary() {
    return {
      suite: suiteName,
      pass: pass,
      fail: fail,
      total: pass + fail,
      results: results
    };
  }

  return {
    test: test,
    assert: assert,
    assertEqual: assertEqual,
    assertDeepEqual: assertDeepEqual,
    assertThrows: assertThrows,
    summary: summary
  };
}

module.exports = {
  createSuite: createSuite
};
