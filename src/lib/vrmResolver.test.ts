import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAttenuatedHappy,
  computeRelaxedArmSign,
  computeSpaciousCameraDistance,
  computeVrmAxisParity,
  resolveExpressionBindings,
} from './vrmResolver.ts';
import {
  createAutonomousAgentState,
  stepAutonomousAgent,
} from './autonomousAgent.ts';

test('resolveExpressionBindings supports VRM 1.0 standard keys', () => {
  const bindings = resolveExpressionBindings([
    'aa',
    'oh',
    'ou',
    'ee',
    'ih',
    'blinkLeft',
    'blinkRight',
    'happy',
    'relaxed',
  ]);
  assert.equal(bindings.aa[0], 'aa');
  assert.equal(bindings.oh[0], 'oh');
  assert.equal(bindings.blinkLeft[0], 'blinkLeft');
  assert.equal(bindings.happy[0], 'happy');
});

test('resolveExpressionBindings maps VRM 0.x and VRoid Studio blendshapes', () => {
  const bindings = resolveExpressionBindings([
    'Fcl_MTH_A',
    'Fcl_MTH_O',
    'Fcl_MTH_U',
    'Fcl_MTH_E',
    'Fcl_MTH_I',
    'Fcl_EYE_Close_L',
    'Fcl_EYE_Close_R',
    'Fcl_ALL_Joy',
    'Fcl_ALL_Fun',
  ]);
  assert.equal(bindings.aa[0], 'Fcl_MTH_A');
  assert.equal(bindings.oh[0], 'Fcl_MTH_O');
  assert.equal(bindings.blinkLeft[0], 'Fcl_EYE_Close_L');
  assert.equal(bindings.blinkRight[0], 'Fcl_EYE_Close_R');
  assert.equal(bindings.happy[0], 'Fcl_ALL_Joy');
  assert.equal(bindings.relaxed[0], 'Fcl_ALL_Fun');
});

test('computeRelaxedArmSign returns opposing polarities for left/right arms', () => {
  assert.equal(computeRelaxedArmSign(0.24, true), -1);
  assert.equal(computeRelaxedArmSign(-0.24, false), 1);
  assert.equal(computeRelaxedArmSign(undefined, true), -1);
  assert.equal(computeRelaxedArmSign(undefined, false), 1);
});

test('computeVrmAxisParity flips pitch/roll/arm-forward between VRM 0.x and VRM 1.0 while keeping elbows anatomically forward', () => {
  const vrm0 = computeVrmAxisParity(true);
  const vrm1 = computeVrmAxisParity(false);

  assert.equal(vrm0.pitchDownSign, -1);
  assert.equal(vrm1.pitchDownSign, 1);
  assert.equal(vrm0.armForwardSign, -1);
  assert.equal(vrm1.armForwardSign, 1);
  assert.equal(vrm0.rollRightSign, 1);
  assert.equal(vrm1.rollRightSign, -1);

  // Elbows always bend forward: left negative, right positive for BOTH specs
  assert.equal(vrm0.elbowForwardLeft, -1);
  assert.equal(vrm1.elbowForwardLeft, -1);
  assert.equal(vrm0.elbowForwardRight, 1);
  assert.equal(vrm1.elbowForwardRight, 1);
});

test('computeSpaciousCameraDistance scales cleanly with avatar height and keeps full-stage far enough back', () => {
  const chibiStage = computeSpaciousCameraDistance(1.0, 32, 'upper-body');
  const tallStage = computeSpaciousCameraDistance(1.6, 32, 'upper-body');
  const tallPortrait = computeSpaciousCameraDistance(1.6, 32, 'portrait');

  assert.ok(chibiStage >= 2.35, `Expected chibi stage distance >= 2.35, got ${chibiStage}`);
  assert.ok(tallStage > chibiStage, 'Taller avatar should pull camera further back');
  assert.ok(tallStage > tallPortrait, 'Full-stage view should be further back than portrait view');
  assert.ok(tallPortrait >= 1.55, 'Even close-up portrait must never jam the avatar into the lens');
});

test('computeAttenuatedHappy prevents lip-distortion when mouth opens wide', () => {
  const resting = computeAttenuatedHappy(0.35, 0, 0);
  const talkingWide = computeAttenuatedHappy(0.35, 0.95, 0.2);
  assert.ok(talkingWide < resting);
  assert.ok(talkingWide >= 0.14);
});

test('autonomous agent transitions naturally between inspect-card, speaking, thinking, engage-user, and explore', () => {
  const agent = createAutonomousAgentState(12345);

  const cardPose = stepAutonomousAgent(agent, {
    elapsed: 1.0,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: true,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: -0.24,
  });
  assert.equal(agent.mode, 'inspect-card');
  assert.ok(cardPose.lookWorldX > 0, 'RTL showcase card is on the right (+X), so lookWorldX must be positive');
  assert.ok(cardPose.rootYaw > 0, 'Body should turn toward the right-side showcase card');

  const engageUp = stepAutonomousAgent(agent, {
    elapsed: 2.0,
    pointerX: 0.6,
    pointerY: 0.7,
    pointerAgeSec: 0.2,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.24,
  });
  assert.equal(agent.mode, 'engage-user');
  assert.ok(engageUp.headPitchDown < 0, 'Looking UP at high pointerY must produce negative headPitchDown');
  assert.ok(engageUp.headYaw > 0, 'Looking RIGHT at positive pointerX must produce positive headYaw');

  const explorePose = stepAutonomousAgent(agent, {
    elapsed: 6.5,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 8.0,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.24,
  });
  assert.equal(agent.mode, 'explore');
  assert.ok(Number.isFinite(explorePose.rootX) && Number.isFinite(explorePose.lookWorldX));
});
