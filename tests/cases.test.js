'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/engine.js');
const { runCases } = require('../src/cases.js');

for (const r of runCases(C)) {
  test(`${r.id} [${r.group}] ${r.title}`, () => {
    assert.strictEqual(r.error, null, r.error || '');
    for (const c of r.checks) assert.ok(c.pass, `${c.label}: got "${c.got}", wanted "${c.want}"`);
  });
}
