import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

test('petBounds clamps dimensions proportionally to min/max bounds', () => {
  const petBounds = require('../electron/petBounds.cjs');

  const tooSmall = petBounds.clampPetSize(80, 100);
  assert.equal(tooSmall.width, petBounds.MIN_PET_WIDTH);
  assert.equal(tooSmall.height, Math.round(petBounds.MIN_PET_WIDTH / petBounds.PET_ASPECT_RATIO));

  const tooLarge = petBounds.clampPetSize(1600, 2000);
  assert.equal(tooLarge.width, petBounds.MAX_PET_WIDTH);
  assert.equal(tooLarge.height, Math.round(petBounds.MAX_PET_WIDTH / petBounds.PET_ASPECT_RATIO));
});

test('getDefaultBounds places default pet at bottom-right workArea with 24px margin', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const workArea = { x: 0, y: 0, width: 1920, height: 1040 };
  const b = petBounds.getDefaultBounds(workArea);

  assert.equal(b.width, petBounds.DEFAULT_PET_WIDTH);
  assert.equal(b.height, petBounds.DEFAULT_PET_HEIGHT);
  assert.equal(b.x, 1920 - petBounds.DEFAULT_PET_WIDTH - petBounds.DEFAULT_MARGIN);
  assert.equal(b.y, 1040 - petBounds.DEFAULT_PET_HEIGHT - petBounds.DEFAULT_MARGIN);
});

test('validateBoundsOnDisplays keeps valid secondary monitor bounds and recovers unplugged off-screen bounds', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const primary = { x: 0, y: 0, width: 1920, height: 1040 };
  const secondary = { x: 1920, y: 0, width: 1920, height: 1080 };

  const savedOnSecondary = { x: 2100, y: 300, width: 400, height: 541 };
  const kept = petBounds.validateBoundsOnDisplays(savedOnSecondary, [primary, secondary], primary);
  assert.equal(kept.x, 2100);
  assert.equal(kept.y, 300);
  assert.equal(kept.width, 400);

  // Secondary monitor unplugged -> must fall back to primary bottom-right
  const recovered = petBounds.validateBoundsOnDisplays(savedOnSecondary, [primary], primary);
  const def = petBounds.getDefaultBounds(primary);
  assert.deepEqual(recovered, def);
});

test('scaleBoundsFromBottomCenter preserves bottom-center anchor while scaling proportionally', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const start = { x: 1000, y: 500, width: 340, height: 460 };
  const startAnchorX = start.x + start.width / 2;
  const startAnchorY = start.y + start.height;

  const grown = petBounds.scaleBoundsFromBottomCenter(start, 1.08);
  assert.ok(grown.width > start.width);
  assert.ok(grown.height > start.height);
  assert.ok(Math.abs(grown.x + grown.width / 2 - startAnchorX) <= 1);
  assert.ok(Math.abs(grown.y + grown.height - startAnchorY) <= 1);
});

test('scaleBoundsFromTopLeft keeps top-left fixed and preserves aspect ratio', () => {
  const petBounds = require('../electron/petBounds.cjs');
  const start = { x: 200, y: 150, width: 340, height: 460 };
  const resized = petBounds.scaleBoundsFromTopLeft(start, 510);

  assert.equal(resized.x, 200);
  assert.equal(resized.y, 150);
  assert.equal(resized.width, 510);
  assert.equal(resized.height, Math.round(510 / petBounds.PET_ASPECT_RATIO));
});

test('resolveCanvasPixelCoords handles HiDPI scaling, flips Y for WebGL, and rejects out-of-bounds points', async () => {
  const { resolveCanvasPixelCoords } = await import('../src/types/petBridge.ts');
  const rect = { left: 10, top: 20, width: 340, height: 460 };

  // Top-left pixel inside canvas -> glX = 0, glY = canvasHeight - 1
  const topLeft = resolveCanvasPixelCoords(10, 20, rect, 680, 920);
  assert.deepEqual(topLeft, { glX: 0, glY: 919 });

  // Center pixel on 1.5x HiDPI canvas (510x690)
  const center = resolveCanvasPixelCoords(180, 250, rect, 510, 690);
  assert.deepEqual(center, { glX: 255, glY: 344 });

  // Outside bounds -> null
  assert.equal(resolveCanvasPixelCoords(9.5, 25, rect, 680, 920), null);
  assert.equal(resolveCanvasPixelCoords(351, 25, rect, 680, 920), null);
  assert.equal(resolveCanvasPixelCoords(50, 481, rect, 680, 920), null);
});

const niri = require('../electron/petNiriBounds.cjs');
const display = { width: 1706, height: 1066 };
const cropped = { source: 'niri', x: 1118, y: 419 + 1 / 3, width: 582, height: 854 };

test('niri preserves fractional positions and the independent width and height of a cropped pet', () => {
  const window = {
    id: 42, is_floating: true,
    layout: { tile_pos_in_workspace_view: [1116, cropped.y - 3], window_offset_in_tile: [2, 3], window_size: [582, 854] },
  };
  assert.deepEqual(niri.windowBounds(window), cropped);
  assert.deepEqual(niri.savedBounds(cropped, display), cropped);
  assert.equal(niri.windowBounds({ ...window, is_floating: false }), null);
  assert.equal(niri.windowBounds({ ...window, layout: {} }), null);
});

test('niri ignores Wayland placeholders, malformed and unreachable bounds but accepts a real origin', () => {
  const origin = { ...cropped, x: 0, y: 0 };
  assert.deepEqual(niri.savedBounds(origin, display), origin);
  for (const bad of [null, { ...origin, source: undefined }, { ...cropped, width: 0 },
    { ...cropped, height: 1e9 }, { ...cropped, x: NaN }, { ...cropped, y: -850 }]) {
    assert.equal(niri.savedBounds(bad, display), null);
  }
  assert.equal(niri.savedBounds(cropped, { width: 1024, height: 768 }), null);
});

test('niri restores the size first, then moves from the newly measured position on the same window', () => {
  const place = niri.createPlacement(cropped);
  const actions = [];
  const step = current => place(42, current, action => actions.push(action));
  assert.equal(step({ x: 1339, y: 579, width: 340, height: 460 }), false);
  assert.deepEqual(actions.splice(0), [
    { SetWindowWidth: { id: 42, change: { SetFixed: 582 } } },
    { SetWindowHeight: { id: 42, change: { SetFixed: 854 } } },
  ]);
  assert.equal(step({ ...cropped, x: 1110, y: 498 }), false);
  assert.deepEqual(actions.splice(0), [
    { MoveFloatingWindow: { id: 42, x: { AdjustFixed: 8 }, y: { AdjustFixed: cropped.y - 498 } } },
  ]);
  assert.equal(step(cropped), true);
  assert.deepEqual(actions, []);
  assert.equal(niri.sameBounds(cropped, { ...cropped, y: cropped.y + 0.00001 }), true);
  assert.equal(niri.sameBounds(cropped, { ...cropped, height: 853 }), false);
});

test('niri stops retrying when the compositor constrains a requested placement', () => {
  const place = niri.createPlacement(cropped);
  const fixed = { x: 20, y: 20, width: 340, height: 460 };
  for (let i = 0; i < 6; i++) place(42, fixed, () => {});
  assert.equal(place(42, fixed, () => assert.fail('must stop moving')), true);
});
