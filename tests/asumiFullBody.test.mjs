import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PNG } from 'pngjs';
import { alphaBounds } from '../scripts/rigkit/index.mjs';
import { parseRigManifest } from '../src/characters/parseRig.ts';
import { petFraming } from '../src/engine/petFraming.ts';
import menu from '../electron/petMenu.cjs';
import memory from '../electron/petMemory.cjs';
import prefs from '../electron/petPreferences.cjs';
import bounds from '../electron/petNiriBounds.cjs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url));
const packs = ['asumi', 'asumi_school', 'shiki'].map(id =>
  JSON.parse(read('src/characters/' + id + '/pack.json'))).sort((a, b) => a.order - b.order);

for (const pack of packs) {
  const rig = parseRigManifest(JSON.parse(read('public/' + pack.assetBase + '/' + pack.rig)), pack.id);
  test(pack.id + ' has continuous legs, visible shoes and an independent skirt', () => {
    assert.deepEqual([rig.canvasWidth, rig.canvasHeight], [864, 1792]);
    const parts = new Map();
    for (const part of rig.parts) {
      assert(!parts.has(part.id));
      if (part.clipBy) assert(parts.has(part.clipBy));
      parts.set(part.id, part);
      if (pack.id !== 'asumi_school' && part.id !== 'leg_pair') continue;
      const png = PNG.sync.read(read('public/' + part.src));
      assert.deepEqual([png.width, png.height], [part.bounds.w, part.bounds.h]);
      assert(alphaBounds(png));
      if (part.id === 'leg_pair') {
        const { minY, maxY } = alphaBounds(png);
        assert(maxY + part.bounds.y > 1740);
        for (let y = minY; y <= maxY; y++) {
          const row = png.data.subarray(y * png.width * 4, (y + 1) * png.width * 4);
          assert(row.some((v, i) => i % 4 === 3 && v > 6), 'gap at row ' + y);
        }
      }
    }
    const legs = parts.get('leg_pair'), skirt = parts.get('skirt_pleated');
    assert(legs.zIndex < skirt.zIndex);
    assert(legs.bounds.y < skirt.bounds.y + skirt.bounds.h);
    assert(legs.bounds.y < parts.get('body_inner').bounds.y + parts.get('body_inner').bounds.h);
    if (pack.id === 'asumi_school') {
      for (const id of ['headdress_cat', 'collar_bow', 'jacket_torso', 'arm_R', 'arm_L',
        'eye_L_closed', 'eye_R_closed', 'hair_bangs', 'mouth_cavity']) assert(parts.has(id), id);
      assert(!parts.has('bow_head_L'));
    }
  });
  test(pack.id + ' frames both views across desktop window ratios', () => {
    for (const [w, h] of [[340,460], [582,854], [714,503]]) {
      const { canvasHeight: H, canvasWidth: W } = rig;
      const fit = Math.min(w/W, h/H);
      const full = petFraming(rig, pack.render.portraitHeight, true, w, h);
      const near = petFraming(rig, pack.render.portraitHeight, false, w, h);
      const y = (view, px) => h * (1-view.panY)/2 + (px-H/2) * view.zoom * fit;
      assert(y(full, 0) > 0 && y(full, H) < h);
      assert(y(near, Math.min(...rig.parts.map(p => p.bounds.y))) > 0 && y(near, H) > h);
      assert(y(near, rig.eyeLCenter[1]) < h * .36);
      assert(near.zoom > full.zoom);
    }
  });
}

test('outfit and framing choices are independent, saved and scoped to supported rigs', () => {
  const characters = packs.map(p => ({ id: p.id, name: p.i18n['zh-CN'].name, supportsFullBody: true }));
  characters.push({ id: 'other', name: 'Other' });
  const state = { characters, characterId: 'asumi', visible: true, fullBody: false };
  const choices = () => menu.petMenuTemplate(state, {}, {
    refresh() {}, send() {}, preference: p => Object.assign(state, p),
  }).find(m => m.label === '切换角色').submenu;
  const checked = () => choices().filter(m => m.checked).map(m => m.label);
  assert.deepEqual(checked(), ['锦明日海 · 冬装', '近景']);
  choices().find(m => m.label === '全身').click();
  choices()[1].click();
  assert.deepEqual(checked(), ['锦明日海 · 校服', '全身']);
  const saved = prefs.preferences({ lastCharacter: state.characterId, fullBody: state.fullBody });
  assert.equal(saved.fullBody, true);
  assert.equal(saved.lastCharacter, 'asumi_school');
  choices()[2].click();
  assert.deepEqual(checked(), ['雪景四季', '全身']);
  choices()[3].click();
  assert.deepEqual(checked(), ['Other']);
  assert(!choices().some(m => m.label === '全身'));
});

test('first full-length view fits a cropped window without mutating the close-up layout', () => {
  const box = { x: 1337, y: 677, width: 417, height: 564, source: 'niri' };
  const fit = bounds.fitOnDisplay(box, { width: 1706, height: 1066 });
  assert.deepEqual(fit, { ...box, x: 1289, y: 502 });
  assert.equal(box.y, 677);
});

test('school and winter outfits share Asumi’s notebook while the streamer stays separate', () => {
  const book = new memory.PetMemory();
  assert.equal(book.change('asumi_school', 'name', '阿锦'), '');
  assert.equal(book.read('asumi').name, '阿锦');
  assert.equal(book.read('shiki').name, '');
  assert.match(memory.persona('asumi_school'), /千玉学园/);
});
