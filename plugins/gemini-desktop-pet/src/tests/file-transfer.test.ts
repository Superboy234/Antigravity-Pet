import assert from 'node:assert/strict';
import test from 'node:test';
import {transferPlan} from '../file-transfer';

test('a paste that carries text is left to the text field', () => {
  // Spreadsheet cells arrive as text plus a bitmap of the selection.
  assert.equal(transferPlan({source:'paste',hasText:true,slots:0}).intercept, false);
  assert.equal(transferPlan({source:'paste',hasText:true,slots:5}).intercept, false);
});

test('a paste is not swallowed when no file can be attached', () => {
  assert.equal(transferPlan({source:'paste',hasText:false,slots:0}).intercept, false);
});

test('a file paste with room is attached, and a file drop is always intercepted', () => {
  assert.deepEqual(transferPlan({source:'paste',hasText:false,slots:3}), {intercept:true,slots:3});
  assert.deepEqual(transferPlan({source:'drop',hasText:false,slots:0}), {intercept:true,slots:0});
  assert.deepEqual(transferPlan({source:'drop',hasText:true,slots:2}), {intercept:true,slots:2});
});
