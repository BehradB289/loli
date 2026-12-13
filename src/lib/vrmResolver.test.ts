import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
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
  triggerAgentAction,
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

test('computeVrmAxisParity moves downward limbs strictly forward/backward in Three.js XYZ Euler order for both VRM 0.x and VRM 1.0', () => {
  const vrm0 = computeVrmAxisParity(true);
  const vrm1 = computeVrmAxisParity(false);

  assert.equal(vrm0.pitchDownSign, -1);
  assert.equal(vrm1.pitchDownSign, 1);
  assert.equal(vrm0.armForwardSign, 1);
  assert.equal(vrm1.armForwardSign, -1);
  assert.equal(vrm0.legForwardSign, 1);
  assert.equal(vrm1.legForwardSign, -1);
  assert.equal(vrm0.kneeBendBackSign, -1);
  assert.equal(vrm1.kneeBendBackSign, 1);

  // Mathematical verification using actual Three.js 'XYZ' Euler rotations on a downward limb (0, -1, 0):
  // VRM 0.x faces -Z locally; VRM 1.0 faces +Z locally.
  const vrm0LegFwd = new THREE.Vector3(0, -1, 0).applyEuler(new THREE.Euler(vrm0.legForwardSign * 0.5, 0, 0, 'XYZ'));
  const vrm0KneeBack = new THREE.Vector3(0, -1, 0).applyEuler(new THREE.Euler(vrm0.kneeBendBackSign * 0.6, 0, 0, 'XYZ'));
  assert.ok(vrm0LegFwd.z < -0.2, `VRM 0.x forward leg should point to -Z, got z=${vrm0LegFwd.z}`);
  assert.ok(vrm0KneeBack.z > 0.2, `VRM 0.x bent knee should point to +Z (back), got z=${vrm0KneeBack.z}`);

  const vrm1LegFwd = new THREE.Vector3(0, -1, 0).applyEuler(new THREE.Euler(vrm1.legForwardSign * 0.5, 0, 0, 'XYZ'));
  const vrm1KneeBack = new THREE.Vector3(0, -1, 0).applyEuler(new THREE.Euler(vrm1.kneeBendBackSign * 0.6, 0, 0, 'XYZ'));
  assert.ok(vrm1LegFwd.z > 0.2, `VRM 1.0 forward leg should point to +Z, got z=${vrm1LegFwd.z}`);
  assert.ok(vrm1KneeBack.z < -0.2, `VRM 1.0 bent knee should point to -Z (back), got z=${vrm1KneeBack.z}`);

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

test('computeAttenuatedHappy attenuates smile strongly when mouth opens so visemes never clip', () => {
  const resting = computeAttenuatedHappy(0.35, 0, 0);
  const talkingOpen = computeAttenuatedHappy(0.35, 0.45, 0.1);
  assert.ok(talkingOpen < resting * 0.4, 'Happy morph should drop strongly while mouth is open');
  assert.ok(talkingOpen >= 0.05);
});

test('autonomous agent transitions naturally between inspect-card, engage-user, and explore', () => {
  const agent = createAutonomousAgentState(12345);

  const cardPose = stepAutonomousAgent(agent, {
    elapsed: 1.0,
    dt: 0.016,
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
    dt: 0.016,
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
    elapsed: 3.5,
    dt: 0.016,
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

test('triggerAgentAction drives real bipedal walking locomotion and lively dance/wave/spin emotes', () => {
  const agent = createAutonomousAgentState(777);
  const startX = agent.currentX;
  const startZ = agent.currentZ;

  // 1. Walk action moves avatar across stage with alternating leg stride & backward knee flexion
  triggerAgentAction(agent, 'walk', 1.0, 1.4);
  let maxLegSwing = 0;
  let maxKneeBend = 0;
  let sawWalkingMode = false;
  for (let i = 1; i <= 40; i++) {
    const pose = stepAutonomousAgent(agent, {
      elapsed: 1.0 + i * 0.03,
      dt: 0.03,
      pointerX: 0,
      pointerY: 0,
      pointerAgeSec: 10,
      isSpeaking: false,
      isThinking: false,
      isGlancingAtCard: false,
      isHeadTouched: false,
      speechEnergy: 0,
      modelHeight: 1.4,
      cardYaw: 0.2,
    });
    if (agent.mode === 'walking') sawWalkingMode = true;
    maxLegSwing = Math.max(maxLegSwing, Math.abs(pose.leftLegForward), Math.abs(pose.rightLegForward));
    maxKneeBend = Math.max(maxKneeBend, pose.leftKneeBend, pose.rightKneeBend);
  }
  const movedDist = Math.hypot(agent.currentX - startX, agent.currentZ - startZ);
  assert.ok(sawWalkingMode, 'Agent must enter walking mode when walk action is triggered');
  assert.ok(movedDist > 0.15, `Expected noticeable walking travel, got ${movedDist}`);
  assert.ok(maxLegSwing > 0.15 && maxKneeBend > 0.15, 'Walking must articulate hips and knees');

  // 2. Dance action enters dancing mode with lively arm lift, hip sway, and happy boost
  triggerAgentAction(agent, 'dance', 4.0, 1.4);
  const dancePose = stepAutonomousAgent(agent, {
    elapsed: 5.1,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.2,
  });
  assert.equal(agent.mode, 'dancing');
  assert.ok(dancePose.emoteHappyBoost > 0.2, 'Dance must boost joyful expression');
  assert.ok(dancePose.leftArmLift > 0.2 || dancePose.rightArmLift > 0.2, 'Dance must lift arms rhythmically');

  // 3. Wave action raises right arm cheerfully
  triggerAgentAction(agent, 'wave', 12.0, 1.4);
  const wavePose = stepAutonomousAgent(agent, {
    elapsed: 13.0,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.2,
  });
  assert.equal(agent.mode, 'waving');
  assert.ok(wavePose.rightArmLift > 1.0, `Wave should lift right arm high, got ${wavePose.rightArmLift}`);

  // 4. Spin action performs full 360° yaw rotation smoothly
  triggerAgentAction(agent, 'spin', 20.0, 1.4);
  const midSpin = stepAutonomousAgent(agent, {
    elapsed: 21.1,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.2,
  });
  assert.equal(agent.mode, 'spinning');
  assert.ok(Math.abs(midSpin.rootYaw) > 1.5, 'Mid-spin should rotate body significantly');
});
