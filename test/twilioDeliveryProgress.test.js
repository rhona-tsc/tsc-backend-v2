import test from 'node:test';import assert from 'node:assert/strict';import {deliveryProgressFilter as filter} from '../utils/twilioDeliveryProgress.js';
const permits=(current,incoming)=>!filter('status',incoming).status.$nin.includes(current);
test('late sent/queued callbacks cannot replace an undelivered result',()=>{assert.equal(permits('undelivered','sent'),false);assert.equal(permits('failed','queued'),false);assert.equal(permits('read','sent'),false);});
test('normal progress and duplicate callbacks remain accepted',()=>{assert.equal(permits('queued','sent'),true);assert.equal(permits('sent','delivered'),true);assert.equal(permits('delivered','read'),true);assert.equal(permits('undelivered','undelivered'),true);});
test('conflicting terminal outcomes do not overwrite verified delivery evidence',()=>{assert.equal(permits('read','undelivered'),false);assert.equal(permits('undelivered','delivered'),false);assert.equal(filter('deliveryStatus','unknown'),null);});
