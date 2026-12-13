import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAttenuatedHappy,
  computeRelaxedArmSign,
  resolveExpressionBindings,
} from './vrmResolver';

test('resolveExpressionBindings matches VRM 1.0, VRM 0.x, and VRoid/Blender morph keys', () => {
  const vrm1 = resolveExpressionBindings(['aa', 'oh', 'ou', 'ee', 'ih', 'blinkLeft', 'blinkRight', 'happy', 'relaxed']);
  assert.deepEqual(vrm1.aa, ['aa']);
  assert.deepEqual(vrm1.blinkLeft, ['blinkLeft']);
  assert.deepEqual(vrm1.happy, ['happy']);

  const vroidGlb = resolveExpressionBindings([
    'Fcl_MTH_A',
    'Fcl_MTH_O',
    'Fcl_MTH_U',
    'Fcl_MTH_E',
    'Fcl_MTH_I',
    'Fcl_EYE_Close',
    'Fcl_ALL_Joy',
  ]);
  assert.deepEqual(vroidGlb.aa, ['Fcl_MTH_A']);
  assert.deepEqual(vroidGlb.oh, ['Fcl_MTH_O']);
  assert.deepEqual(vroidGlb.blinkLeft, ['Fcl_EYE_Close']);
  assert.deepEqual(vroidGlb.blinkRight, ['Fcl_EYE_Close']);
  assert.deepEqual(vroidGlb.happy, ['Fcl_ALL_Joy']);
});

test('computeRelaxedArmSign dynamically folds arms downward in both VRM 0.x and 1.0', () => {
  assert.equal(computeRelaxedArmSign(0.25, true), -1);
  assert.equal(computeRelaxedArmSign(-0.25, false), 1);
  assert.equal(computeRelaxedArmSign(-0.25, true), 1);
});

test('computeAttenuatedHappy reduces smile distortion when mouth opens wide', () => {
  const closed = computeAttenuatedHappy(0.38, 0, 0);
  const wideOpen = computeAttenuatedHappy(0.38, 0.9, 0.2);
  assert.equal(closed, 0.38);
  assert.ok(wideOpen < 0.22);
});
