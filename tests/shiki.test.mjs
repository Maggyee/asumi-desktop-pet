import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { alphaBounds } from '../scripts/rigkit/index.mjs';
import { easeHairTravel, hairDrapeWeight } from '../src/engine/hairDrape.ts';
import menu from '../electron/petMenu.cjs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url));
const packs = ['asumi', 'shiki', 'langcore'].map(id =>
  JSON.parse(read('src/characters/' + id + '/pack.json'))
).sort((a, b) => a.order - b.order);

test('Shiki is a separate character after Asumi in the desktop menu', () => {
  const characters = packs.map(p => ({ id: p.id, name: p.i18n['zh-CN'].name }));
  assert.deepEqual(characters.map(c => c.id), ['asumi', 'shiki', 'langcore']);
  const state = { characterId: 'asumi', characters, visible: true };
  const events = [];
  const choices = () => menu.petMenuTemplate(state, {}, { send: e => events.push(e), refresh() {} })
    .find(item => item.label === '切换角色').submenu;
  assert.equal(choices()[1].label, '雪景四季');
  choices()[1].click();
  assert.deepEqual(events, [{ type: 'select-character', characterId: 'shiki' }]);
  assert.equal(choices()[1].checked, true);
  choices()[0].click();
  assert.equal(state.characterId, 'asumi');
});

test('Shiki textures match their meshes, with independent eye and mouth masks', () => {
  const pack = packs.find(p => p.id === 'shiki');
  const rig = parseRigManifest(JSON.parse(read('public/' + pack.assetBase + '/' + pack.rig)), pack.id);
  const parts = new Map();
  for (const part of rig.parts) {
    assert(!parts.has(part.id), part.id);
    assert(part.src.startsWith(pack.assetBase + '/parts/'));
    const texture = PNG.sync.read(read('public/' + part.src));
    assert.deepEqual([texture.width, texture.height], [part.bounds.w, part.bounds.h]);
    assert.ok(alphaBounds(texture), part.id);
    if (part.clipBy) assert.ok(parts.has(part.clipBy), part.id);
    parts.set(part.id, part);
  }
  for (const side of ['L', 'R']) {
    const eye = 'eye_' + side + '_';
    const [x, y] = rig['eye' + side + 'Center'];
    const b = parts.get(eye + 'sclera').bounds;
    assert(x > b.x && x < b.x + b.w && y > b.y && y < b.y + b.h);
    assert.ok(parts.has(eye + 'closed'));
    for (const layer of ['iris', 'highlight_main', 'highlight_sub', 'starry']) {
      assert.equal(parts.get(eye + layer).clipBy, eye + 'sclera');
    }
  }
  assert.equal(parts.get('mouth_teeth').clipBy, 'mouth_cavity');
  assert.equal(parts.get('mouth_tongue').clipBy, 'mouth_cavity');
  assert(parts.get('headdress_phones').zIndex < parts.get('hair_bangs').zIndex);
  assert(parts.get('headdress_snow').zIndex > parts.get('hair_bangs').zIndex);
});

test('Shiki keeps the crown attached and both star ornaments inside the pet viewport', () => {
  const pack = packs.find(p => p.id === 'shiki');
  assert.equal(pack.render.backHairDrape, true);
  const rig = parseRigManifest(JSON.parse(read('public/' + pack.assetBase + '/' + pack.rig)), pack.id);
  const { canvasWidth: width, headPivot: [, pivotY] } = rig;
  const { x, y, w, h } = rig.parts.find(p => p.id === 'back_hair').bounds;
  const length = (y + h - pivotY) * 0.8;
  assert.equal(hairDrapeWeight(y, pivotY, length), 0);
  assert.equal(hairDrapeWeight(y + h, pivotY, length), 1);
  const starY = 690;
  const weight = hairDrapeWeight(starY, pivotY, length);
  assert.ok(weight > 0.9);
  const edge = width * (1 - 1 / 1.06) / 2;
  for (const shift of [-240, -100, 0, 100, 240]) {
    let previous = 0;
    for (let restX = x; restX <= x + w; restX++) {
      const liveX = easeHairTravel(restX, restX + shift, width);
      assert.ok(liveX > edge && liveX < width - edge);
      assert.ok(liveX > previous, 'neighbouring strands must not collapse onto the same edge');
      if (shift === 0) assert.equal(liveX, restX);
      previous = liveX;
    }
  }
});
