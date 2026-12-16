import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  computeAttenuatedHappy,
  computeBodyProportionProfile,
  computeRelaxedArmSign,
  computeSpaciousCameraDistance,
  computeVrmAxisParity,
  resolveExpressionBindings,
} from './vrmResolver.ts';
import {
  createAutonomousAgentState,
  detectPersianActionIntent,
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

test('new full-body animations (bow, jump, catpose, stretch) articulate anatomically with strong monitor eye contact', () => {
  const agent = createAutonomousAgentState(999);
  const baseInput = {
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
    autonomousMode: false,
  };

  // Bow: leans spine & chest forward politely
  triggerAgentAction(agent, 'bow', 1.0, 1.4);
  const bowMid = stepAutonomousAgent(agent, { ...baseInput, elapsed: 2.5 });
  assert.equal(agent.mode, 'bowing');
  assert.ok(bowMid.spinePitchDown > 0.25 && bowMid.chestPitchDown > 0.15, 'Bow must pitch torso forward');
  assert.equal(bowMid.liveStatus.labelFa, 'تعظیم محترمانه');

  // Jump: launches upward with airborne rootY arc and cheerful V-arm lift
  triggerAgentAction(agent, 'jump', 5.0, 1.4);
  const jumpAir = stepAutonomousAgent(agent, { ...baseInput, elapsed: 5.6 });
  assert.equal(agent.mode, 'jumping');
  assert.ok(jumpAir.rootY > 0.1, `Jump apex should lift avatar cleanly off ground, got ${jumpAir.rootY}`);
  assert.ok(jumpAir.leftArmLift > 0.8 && jumpAir.rightArmLift > 0.8, 'Jump should raise both arms');
  assert.ok(jumpAir.eyeContactStrength >= 0.9, 'Jump should hold direct monitor eye contact');

  // Gentleman scholar pose: raises right hand thoughtfully near mustache/monocle while left arm rests poised at side
  triggerAgentAction(agent, 'catpose', 10.0, 1.4);
  const catMid = stepAutonomousAgent(agent, { ...baseInput, elapsed: 11.5 });
  assert.equal(agent.mode, 'catposing');
  assert.ok(
    catMid.rightElbowBend > 0.85 && catMid.rightArmLift > 0.55 && catMid.leftElbowBend > 0.3,
    'Gentleman scholar pose must raise right hand thoughtfully while keeping left arm poised',
  );
  assert.equal(catMid.eyeContactStrength, 1.0, 'Gentleman scholar pose must lock full eye contact onto monitor');

  // Stretch: reaches both arms high overhead with gentle chest lift
  triggerAgentAction(agent, 'stretch', 16.0, 1.4);
  const stretchMid = stepAutonomousAgent(agent, { ...baseInput, elapsed: 18.2 });
  assert.equal(agent.mode, 'stretching');
  assert.ok(stretchMid.leftArmLift > 1.2 && stretchMid.rightArmLift > 1.2, 'Stretch must raise arms overhead');
  assert.ok(stretchMid.chestPitchDown < -0.05, 'Stretch should gently lift/arch upper chest');
});

test('smart autonomous planner self-decides actions when autonomousMode is true and stays calm when false', () => {
  const autoAgent = createAutonomousAgentState(31415);
  const manualAgent = createAutonomousAgentState(31415);

  // Advance past nextDecisionAt (6.2s)
  const autoPose = stepAutonomousAgent(autoAgent, {
    elapsed: 7.5,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 12,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.2,
    autonomousMode: true,
    isShowcaseOpen: false,
  });
  assert.ok(autoPose.liveStatus.activeAction !== null, 'Autonomous mode must self-select an action');
  assert.equal(autoPose.liveStatus.isAutonomousDecision, true);

  const manualPose = stepAutonomousAgent(manualAgent, {
    elapsed: 7.5,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 12,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.4,
    cardYaw: 0.2,
    autonomousMode: false,
    isShowcaseOpen: false,
  });
  assert.equal(manualPose.liveStatus.activeAction, null, 'Manual mode must not self-trigger random actions');
  assert.ok(manualPose.eyeContactStrength >= 0.85, 'Idle monitor eye contact must stay strong');
});

test('detectPersianActionIntent recognizes natural Persian requests for all 8 animations', () => {
  assert.equal(detectPersianActionIntent('لونا لطفا برام برقص!'), 'dance');
  assert.equal(detectPersianActionIntent('یکم توی صحنه قدم بزن'), 'walk');
  assert.equal(detectPersianActionIntent('یه ژست گربه‌ای بامزه بگیر'), 'catpose');
  assert.equal(detectPersianActionIntent('از خوشحالی بپر بالا'), 'jump');
  assert.equal(detectPersianActionIntent('یک تعظیم محترمانه کن'), 'bow');
  assert.equal(detectPersianActionIntent('یکم کشش و نرمش انجام بده'), 'stretch');
  assert.equal(detectPersianActionIntent('یه دور ۳۶۰ درجه بچرخ'), 'spin');
  assert.equal(detectPersianActionIntent('برای مهمون‌ها دست تکون بده'), 'wave');
  assert.equal(detectPersianActionIntent('قیمت این محصول چقدره؟'), null);
});

test('dead-center monitor eye contact has zero leftward drift at center and off-center stage positions', () => {
  const agent = createAutonomousAgentState(555);
  // Test at center (x = 0, cameraX = 0)
  const centerPose = stepAutonomousAgent(agent, {
    elapsed: 1.0,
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
    autonomousMode: false,
    cameraX: 0,
    cameraZ: 3.0,
  });
  const totalCenterYaw = centerPose.rootYaw + centerPose.spineYaw + centerPose.headYaw;
  assert.ok(
    Math.abs(totalCenterYaw) < 0.015,
    `Expected dead-center total yaw near 0, got ${totalCenterYaw}`,
  );

  // Test standing 0.4m left of center: head + spine + root MUST sum cleanly toward camera at X=0
  agent.currentX = -0.4;
  agent.roamTargetX = -0.4;
  const offCenterPose = stepAutonomousAgent(agent, {
    elapsed: 1.2,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: true,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0.4,
    modelHeight: 1.4,
    cardYaw: 0.2,
    autonomousMode: false,
    cameraX: 0,
    cameraZ: 3.0,
  });
  const expectedYaw = Math.atan2(0.4, 3.0);
  const totalOffCenterYaw = offCenterPose.rootYaw + offCenterPose.spineYaw + offCenterPose.headYaw;
  assert.ok(
    Math.abs(totalOffCenterYaw - expectedYaw) < 0.025,
    `Expected off-center total yaw ~${expectedYaw.toFixed(4)}, got ${totalOffCenterYaw.toFixed(4)}`,
  );
});

test('computeBodyProportionProfile detects chibi bodies and prevents A-pose / arms-down torso clipping', () => {
  const tallTpose = computeBodyProportionProfile({
    modelHeight: 1.55,
    headY: 1.28,
    armRestDx: 0.28,
    armRestDy: 0,
  });
  assert.equal(tallTpose.chibiFactor, 0);
  assert.ok(tallTpose.armRestFoldZ > 1.0, 'T-pose tall avatar should fold arms down ~65 deg');

  const chibiArmsDown = computeBodyProportionProfile({
    modelHeight: 0.95,
    headY: 0.45,
    armRestDx: 0.04,
    armRestDy: -0.18,
  });
  assert.ok(chibiArmsDown.chibiFactor > 0.85, `Expected high chibiFactor, got ${chibiArmsDown.chibiFactor}`);
  assert.ok(
    chibiArmsDown.armRestFoldZ < 0.15,
    `Arms-down chibi model must NOT fold inward into torso (got ${chibiArmsDown.armRestFoldZ})`,
  );
  assert.ok(chibiArmsDown.armLiftScale < 0.75, 'Chibi arm lift must scale down to clear giant head');
  assert.ok(chibiArmsDown.legStrideScale < 0.75, 'Chibi stride must scale down for stubby legs');
  assert.ok(chibiArmsDown.waddleRollScale > 1.4, 'Chibi walking should include cute gentle waddle');
});

test('Ajdarkhan chibi gentleman poses scale cleanly and recognize mustache/scholar Persian intents', () => {
  assert.equal(detectPersianActionIntent('اژدرخان یه ژست باوقار با سبیل بگیر'), 'catpose');
  assert.equal(detectPersianActionIntent('تک‌عینکت رو نشون بده'), 'catpose');

  const tallAgent = createAutonomousAgentState(77);
  const chibiAgent = createAutonomousAgentState(77);
  triggerAgentAction(tallAgent, 'wave', 1.0, 1.5);
  triggerAgentAction(chibiAgent, 'wave', 1.0, 0.95);

  const tallWave = stepAutonomousAgent(tallAgent, {
    elapsed: 1.8,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 1.5,
    cardYaw: 0,
    chibiFactor: 0,
  });
  const chibiWave = stepAutonomousAgent(chibiAgent, {
    elapsed: 1.8,
    dt: 0.016,
    pointerX: 0,
    pointerY: 0,
    pointerAgeSec: 10,
    isSpeaking: false,
    isThinking: false,
    isGlancingAtCard: false,
    isHeadTouched: false,
    speechEnergy: 0,
    modelHeight: 0.95,
    cardYaw: 0,
    chibiFactor: 1,
  });

  assert.ok(
    chibiWave.rightArmLift < tallWave.rightArmLift,
    'Chibi wave lift must stay compact so stubby hand clears giant head',
  );
  assert.ok(
    chibiWave.rightElbowBend < tallWave.rightElbowBend,
    'Chibi elbow bend must stay gentle so short forearm does not twist',
  );
});

