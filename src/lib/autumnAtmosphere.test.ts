import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTUMN_LEAF_PALETTE,
  generateFallingLeaves,
  generateRainDrops,
  generateRainRipples,
  generateSettledLeaves,
  getAutumnSceneTheme,
  stepFallingLeaf,
  stepRainDrop,
} from './autumnAtmosphere';

test('getAutumnSceneTheme returns distinct sunlit Light and moody ember Dark orange palettes', () => {
  const light = getAutumnSceneTheme('light');
  const dark = getAutumnSceneTheme('dark');

  assert.notEqual(light.fogColor, dark.fogColor);
  assert.notEqual(light.daisColor, dark.daisColor);
  assert.ok(light.hemiIntensity > dark.hemiIntensity);
  assert.ok(light.stageGradientCss.includes('#fffaf4'));
  assert.ok(dark.stageGradientCss.includes('#3c1e12'));
});

test('generateFallingLeaves and stepFallingLeaf animate smoothly and respawn above canopy', () => {
  const leaves = generateFallingLeaves(80);
  assert.equal(leaves.length, 80);

  for (const leaf of leaves) {
    assert.ok(leaf.colorIndex >= 0 && leaf.colorIndex < AUTUMN_LEAF_PALETTE.length);
    assert.ok(leaf.fallSpeed > 0.1 && leaf.fallSpeed < 0.6);
  }

  const probe = { ...leaves[0], y: 0.03 };
  const pose = stepFallingLeaf(probe, 0.2, 2.5);
  assert.ok(pose.y > 3.0, `Expected landed leaf to respawn above canopy, got ${pose.y}`);
});

test('generateRainDrops, stepRainDrop, settled leaves, and ripples produce bounded particles', () => {
  const drops = generateRainDrops(120);
  assert.equal(drops.length, 120);

  const drop = { ...drops[0], y: 0.05 };
  stepRainDrop(drop, 0.25);
  assert.ok(drop.y > 4.0, 'Rain drop should recycle cleanly above the stage');

  const settled = generateSettledLeaves(20);
  assert.equal(settled.length, 20);
  assert.ok(settled.every((l) => l.y > 0 && l.y < 0.05));

  const ripples = generateRainRipples(16);
  assert.equal(ripples.length, 16);
  assert.ok(ripples.every((r) => r.period > 1 && r.maxScale > 0.05));
});
