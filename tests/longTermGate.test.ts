import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLongTermGatePass } from '../server/longTermGate';

test('Option A Long-Term Rule Gate passes BUY and WAIT, and blocks AVOID', () => {
  assert.equal(classifyLongTermGatePass('BUY'), true);
  assert.equal(classifyLongTermGatePass('WAIT'), true);
  assert.equal(classifyLongTermGatePass('AVOID'), false);
});
