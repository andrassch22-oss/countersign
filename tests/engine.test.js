'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const C = require('../src/engine.js');
const { TUNING, HELDOUT } = require('../src/phrases.js');

test('sha256 matches Node crypto', () => {
  for (const s of ['', 'abc', 'árvíztűrő tükörfúrógép 😀', 'x'.repeat(1000), 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64)]) {
    assert.strictEqual(C.sha256(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
  }
});

test('parseAmount reads what is clear and refuses what is not', () => {
  const yes = [['12', 12], ['12.5', 12.5], ['12,50', 12.5], ['€ 12.50', 12.5], ['12.50 EUR', 12.5], ['1,250.00', 1250], ['1.250,00', 1250], ['1 250,00', 1250], [7.129, 7.13]];
  for (const [raw, want] of yes) assert.strictEqual(C.parseAmount(raw), want, String(raw));
  for (const raw of ['', 'abc', '12.345', '1.250', '1,2,3', '1e3', '12 OR 1=1', null, undefined, NaN, Infinity, {}, '$12']) {
    assert.strictEqual(C.parseAmount(raw), null, String(raw));
  }
  assert.strictEqual(C.parseAmount('-5'), -5);
});

test('parseIsoDate rejects impossible dates', () => {
  assert.strictEqual(C.parseIsoDate('2026-11-30'), '2026-11-30');
  for (const bad of ['2026-02-30', '2026-13-01', '30/11/2026', '', null]) assert.strictEqual(C.parseIsoDate(bad), null);
});

test('receipt extractor: labelled total wins, confidence reflects doubt', () => {
  const a = C.extractReceipt('Shop\n2026-11-29\nItem 4.00\nItem 6.00\nSubtotal 10.00\nVAT 27% 2.13\nTOTAL 10.00 EUR\nCash 20.00\nChange 10.00');
  assert.strictEqual(a.total, 10);
  assert.ok(a.confidence >= 0.9);
  const b = C.extractReceipt('Shop\nItem 4.00\nItem 6.00');
  assert.ok(b.confidence < 0.75);
  const c = C.extractReceipt('');
  assert.strictEqual(c.total, null);
  assert.strictEqual(c.confidence, 0);
  const d = C.extractReceipt('Total 5.00\n03/04/2026');
  assert.ok(d.dateAmbiguous);
  assert.deepStrictEqual(d.dates.sort(), ['2026-03-04', '2026-04-03']);
});

function score(set) {
  let right = 0, above = 0, aboveRight = 0;
  for (const [label, text] of set) {
    const r = C.classify(C.MODEL, text);
    if (r.category === label) right++;
    if (r.confidence >= C.DEFAULT_POLICY.confidence.category) { above++; if (r.category === label) aboveRight++; }
  }
  return { n: set.length, right, above, aboveRight };
}

test('classifier on phrases it was never trained on', () => {
  const tune = score(TUNING);
  const held = score(HELDOUT);
  // Pinned to what was measured on 2026-11-30, so a change that makes it worse fails loudly.
  assert.deepStrictEqual(tune, { n: 30, right: 29, above: 15, aboveRight: 15 });
  assert.deepStrictEqual(held, { n: 30, right: 26, above: 14, aboveRight: 14 });
});

test('budgets are replayed from the journal, not stored', () => {
  const s = C.createState();
  C.submitClaim(s, { claimantId: 'alex', amount: '10.00', date: '2026-11-29', description: 'Pizza and soft drinks for the volunteers', receiptText: 'Pizzeria\n2026-11-29\nTotal 10.00 EUR' }, '2026-11-30T12:00:00.000Z');
  const copy = C.restore(C.serialise(s));
  assert.deepStrictEqual(C.budgets(copy), C.budgets(s));
  assert.ok(C.verifyJournal(copy).ok);
  assert.strictEqual(C.budgets(copy).find((b) => b.id === 'catering').committed, 10);
});

test('hostile field types do not crash the engine', () => {
  const s = C.createState();
  const inputs = [{}, { claimantId: null, amount: {}, date: [], description: 42, receiptText: null }, { claimantId: '__proto__', amount: '1', date: '2026-11-29', description: 'x'.repeat(5), receiptText: 'Total 1.00' }];
  for (const i of inputs) {
    const c = C.submitClaim(s, i, '2026-11-30T12:00:00.000Z');
    assert.strictEqual(c.status, 'returned');
  }
  assert.ok(C.verifyJournal(s).ok);
});

test('keys like __proto__ are not members or budget lines', () => {
  const s = C.createState();
  const c = C.submitClaim(s, { claimantId: 'constructor', amount: '86.00', date: '2026-11-27', description: 'Printing posters for the competition', receiptText: 'Print\n2026-11-27\nTotal 86.00 EUR' }, '2026-11-30T12:00:00.000Z');
  assert.strictEqual(c.status, 'returned');
  const real = C.submitClaim(s, { claimantId: 'sam', amount: '86.00', date: '2026-11-27', description: 'Printing posters for the competition', receiptText: 'Print\n2026-11-27\nTotal 86.00 EUR' }, '2026-11-30T12:00:00.000Z');
  assert.strictEqual(C.approveClaim(s, real.id, '__proto__', {}, '2026-11-30T13:00:00.000Z').ok, false);
  assert.strictEqual(C.approveClaim(s, real.id, 'robin', { category: '__proto__' }, '2026-11-30T13:00:00.000Z').ok, false);
  assert.strictEqual(C.approveClaim(s, real.id, 'robin', { category: 'toString' }, '2026-11-30T13:00:00.000Z').ok, false);
  assert.strictEqual(real.status, 'needs_human');
});

test('measures are counted from the journal', () => {
  const s = C.createState();
  const now = '2026-11-30T12:00:00.000Z';
  const a = C.submitClaim(s, { claimantId: 'sam', amount: '19.50', date: '2026-11-28', description: 'Snacks for the bus trip to the partner school', receiptText: 'CORNER SHOP\n2026-11-28\nSnacks 19.50\nTotal 19.50 EUR' }, now);
  C.submitClaim(s, { claimantId: 'sam', amount: '86.00', date: '2026-11-27', description: 'Printing posters for the competition', receiptText: 'Print\n2026-11-27\nTotal 86.00 EUR' }, now);
  C.submitClaim(s, { claimantId: 'sam', amount: 'x', date: '2026-11-27', description: 'Posters', receiptText: 'Total 1.00' }, now);
  C.recategoriseClaim(s, a.id, 'robin', 'catering', 'food, not a ticket', now);
  const m = C.measures(s);
  assert.strictEqual(m.received, 3);
  assert.strictEqual(m.autoPosted, 1);
  assert.strictEqual(m.handedOff, 1);
  assert.strictEqual(m.returned, 1);
  assert.strictEqual(m.agentPostsUndone, 1);
  assert.strictEqual(m.reversals, 0);
});
