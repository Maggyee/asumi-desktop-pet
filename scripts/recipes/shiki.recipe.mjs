// Rebuild with node scripts/recipes/shiki.recipe.mjs. All coordinates are in
// the original, registered sheet space. R/L are the character's own sides.
import { FULL_HEIGHT, lowerBody, TORSO_END } from './asumiFullBody.mjs';
import { fileURLToPath } from 'node:url';
import {
  alphaBounds, clamp, createAtomicPackWriter, createEmpty, extractLayerAlpha,
  interpPiecewise, loadRequiredPng, smoothstep,
} from '../rigkit/index.mjs';

const W = 864, H = 1152;
const source = fileURLToPath(new URL('../../assets-src/shiki/', import.meta.url));
const output = fileURLToPath(new URL('../../public/characters/shiki', import.meta.url));
function read(label) {
  return extractLayerAlpha(loadRequiredPng(source, label + '.png', W, H), { mode: 'native', label });
}
const master = read('master_front');
const features = read('sheet_face_features');
const gear = read('sheet_headgear');
const front = read('sheet_front_hair');
const bow = read('sheet_neck_bow');
const arms = read('sheet_arms');
const head = [431, 342], mouth = [431, 305];

function cut(src, [x0, y0, x1, y1], mask = () => 1) {
  const result = createEmpty(W, H);
  for (let y = y0; y <= y1; ++y) {
    for (let x = x0; x <= x1; ++x) {
      const i = (y * W + x) * 4;
      const a = src.data[i + 3];
      if (a < 6) continue;
      const opacity = mask(x, y, src.data[i], src.data[i + 1], src.data[i + 2]);
      if (opacity <= 0) continue;
      result.data.writeUInt32BE(src.data.readUInt32BE(i), i);
      result.data[i + 3] = Math.round(a * opacity);
    }
  }
  return result;
}

// Supersample the tiny expression shapes. Only rasterized during the build.
function shape([cx, cy], rx, ry, sample) {
  const result = createEmpty(W, H);
  for (let y = cy - ry; y <= cy + ry; y++) {
    for (let x = cx - rx; x <= cx + rx; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
        const pixel = sample(x + (i + .5) / 4, y + (j + .5) / 4);
        if (!pixel) continue;
        const [red, green, blue, alpha] = pixel;
        r += red * alpha;
        g += green * alpha;
        b += blue * alpha;
        a += alpha;
      }
      if (a > 0) result.data.set([r / a, g / a, b / a, Math.round(a / 16)], (y * W + x) * 4);
    }
  }
  return result;
}

const previewMasks = new Map();
const pack = createAtomicPackWriter(output, 'shiki', W, FULL_HEIGHT);
function add(id, nameZh, group, png, pivotPx, [meshCols, meshRows], clipBy, includeInSanity = true) {
  if (!alphaBounds(png)) throw new Error('Empty layer: ' + id);
  const name = id.split('_').map(s => s[0].toUpperCase() + s.slice(1)).join(' ');
  if (process.env.SHIKI_DEBUG && (id === 'body_inner' || id.endsWith('_sclera'))) previewMasks.set(id, png);
  pack.registerPart({
    id, name, nameZh, group, png, pivotPx, meshCols, meshRows, clipBy,
    includeInSanity: includeInSanity && Boolean(process.env.SHIKI_DEBUG),
    sanityMask: previewMasks.get(clipBy),
  });
}

function costume() {
  add('back_hair', '星饰长发', 'hair', read('sheet_back_hair'), [431, 145], [22, 26]);
  add('leg_pair', '长袜与舞台鞋', 'body', lowerBody(source), [432, 860], [14, 28]);
  add('body_inner', '舞台服内搭', 'body', cut(read('sheet_body_under'), [0, 0, W-1, TORSO_END]), [432, 490], [16, 36]);
  const neck = shape([432, 327], 29, 36, (x, y) => {
    const d = Math.hypot((x - 432) / 29, (y - 327) / 36);
    return [183, 65, 91, 104 * (1 - smoothstep(.48, 1, d))];
  });
  add('neck_shadow', '下颌投影', 'body', neck, head, [6, 4], 'body_inner');
  add('skirt_pleated', '音符百褶裙', 'body', read('sheet_dress_skirt'), [432, 580], [20, 18]);
  add('arm_R', '右臂与雪绒袖', 'body', cut(arms, [55, 356, 431, 860]), [332, 398], [12, 18]);
  add('arm_L', '左臂与雪绒袖', 'body', cut(arms, [432, 356, 815, 860]), [530, 398], [12, 18]);

  // Follow the diagonal at the lower edge of the bow. Overlap the knot so
  // the hanging tails can swing independently without exposing a cut line.
  const seam = x => interpPiecewise(x, [[360, 438], [380, 429], [425, 396], [438, 396], [493, 424], [505, 432]]);
  const tail = (x, y) => smoothstep(-3, 1, y - seam(x));
  add('strap_R', '右侧星纹垂带', 'accessory', cut(bow, [358, 389, 432, 580], tail), [426, 395], [6, 12]);
  add('strap_L', '左侧星纹垂带', 'accessory', cut(bow, [433, 389, 505, 580], tail), [438, 395], [6, 12]);
  add('body_collar_bow', '星形领结', 'accessory', cut(bow, [355, 360, 510, 440],
    (x, y) => 1 - smoothstep(2, 6, y - seam(x))), [432, 387], [10, 6]);
}

// The source has different eye heights and lash silhouettes on the two
// sides. Aperture measurements are independent of iris motion.
const eyes = [
  {
    side: 'R', label: '右', center: [374, 241], glint: [391, 240],
    top: [[341, 236], [346, 230], [355, 225], [363, 222], [375, 221], [387, 222], [396, 225], [402, 230]],
    bottom: [[341, 236], [346, 249], [354, 257], [364, 264], [376, 264], [390, 262], [396, 258], [401, 244], [402, 230]],
    lash: [329, 211, 406, 253], crease: [380, 199, 405, 210], brow: [327, 165, 407, 198],
    iris: [[214, 359, 389], [225, 352, 393], [231, 351, 394], [243, 353, 395], [252, 356, 394], [259, 360, 393], [264, 365, 389], [269, 371, 382]],
  },
  {
    side: 'L', label: '左', center: [486, 236], glint: [503, 238],
    top: [[454, 228], [460, 222], [467, 219], [478, 216], [487, 215], [497, 216], [507, 219], [516, 226]],
    bottom: [[454, 228], [460, 248], [468, 257], [478, 259], [493, 260], [503, 254], [510, 245], [516, 226]],
    lash: [451, 206, 528, 247], crease: [451, 195, 474, 207], brow: [451, 164, 528, 193],
    iris: [[209, 471, 500], [218, 466, 506], [228, 464, 508], [238, 465, 507], [247, 466, 504], [253, 467, 500], [259, 470, 494], [264, 477, 487]],
  },
];

function eye({ side, label, center, top, bottom, lash, crease, iris, glint }) {
  const [cx, cy] = center, [gx, gy] = glint;
  const id = 'eye_' + side + '_';
  const layer = (suffix, name, png, mesh, clipped = false, hidden = false) =>
    add(id + suffix, label + name, 'face', png, center, mesh, clipped ? id + 'sclera' : undefined, !hidden);
  const upper = x => interpPiecewise(x, top);
  const lower = x => interpPiecewise(x, bottom);
  const white = shape(center, 36, 30, (x, y) => {
    if (x < top[0][0] || x > top.at(-1)[0] || y < upper(x) - 1 || y > lower(x)) return;
    const t = smoothstep(0, 17, y - upper(x));
    return [193 + t * 62, 189 + t * 65, 211 + t * 44, 255];
  });
  layer('sclera', '眼白', white, [10, 6]);

  // Extend the painted iris under the upper lid. Replace the glint with
  // neighbouring pigment before attaching it to its own tracking layer.
  const left = iris.map(([y, x]) => [y, x]);
  const right = iris.map(([y, , x]) => [y, x]);
  const red = shape(center, 27, 30, (x, y) => {
    if (x < interpPiecewise(y, left) || x > interpPiecewise(y, right)) return;
    const u = Math.floor(x);
    const start = Math.ceil(upper(x)) + 2;
    let v = Math.max(Math.floor(y), start);
    if (x > gx - 6 && Math.abs(y - gy) < 4) v = gy - 5;
    const i = (v * W + u) * 4;
    const [r, g, b] = features.data.subarray(i, i + 3);
    if (g > 108 && (Math.abs(x - cx) > 14 || y >= lower(x) - 1)) return [41, 6, 33, 255];
    if (y < start) return [43, 8, 42, 255];
    return [r, g, b, 255];
  });
  layer('iris', '红宝石虹膜', red, [8, 8], true);
  layer('highlight_main', '眼主高光', cut(features, [gx - 6, gy - 4, gx + 3, gy + 3],
    (x, y, r, g) => smoothstep(48, 225, g)), [4, 4], true);
  layer('highlight_sub', '眼次高光', shape(center, 12, 20, (x, y) => {
    const d = Math.hypot((x - cx + 4) / 2, (y - cy - 15) / 1.3);
    return [255, 238, 247, 194 * (1 - smoothstep(.4, 1, d))];
  }), [4, 4], true);
  layer('starry', '眼星光', shape(center, 16, 18, (x, y) => {
    const d = Math.sqrt(Math.abs(x - cx) / 14) + Math.sqrt(Math.abs(y - cy) / 17);
    return [255, 247, 200, 255 * (1 - smoothstep(.9, 1, d))];
  }), [4, 4], true, true);

  const ink = (x, y, r, g) => 1 - smoothstep(110, 228, g);
  layer('lashes_upper', '上睫毛', cut(features, lash, (x, y, r, g) => {
    const wing = side === 'R' ? 341 - x : x - 516;
    const edge = wing > -7 ? 1 + Math.max(0, 12 - Math.abs(wing + 2) * 1.85) : 0;
    return ink(x, y, r, g) * (1 - smoothstep(0, 1.5, y - upper(x) - edge));
  }), [12, 5]);
  layer('lashes_lower', '下睫毛', shape(center, 30, 26, (x, y) => {
    const t = (x - cx) / 24;
    if (Math.abs(t) < 1 && Math.abs(y - lower(x)) < .62) return [111, 44, 64, 115 * (1 - t * t)];
  }), [10, 3]);
  layer('crease', '眼睑', cut(features, crease, (x, y, r, g) => 1 - smoothstep(189, 246, g)), [6, 2]);
  layer('closed', '闭眼弧线', shape(center, 36, 16, (x, y) => {
    const t = (x - cx) / 33;
    const curve = cy + 6 - 9 * t * t + (side === 'R' ? 2 : -2) * t;
    if (Math.abs(t) < 1 && Math.abs(y - curve) < 2.5 * (1 - t ** 4)) return [61, 20, 44, 250];
  }), [10, 4], false, true);
}

function lips() {
  const [cx, cy] = mouth;
  function pose(id, name, sample, clipBy) {
    add('mouth_' + id, name, 'face', shape(mouth, 18, 14, (x, y) => {
      const u = x - cx, v = y - cy;
      const d = Math.hypot(u / 12.5, (v - 1.5 + .012 * u * u) / 7.6);
      return sample(u, v, d);
    }), mouth, [8, 6], clipBy, false);
  }
  pose('cavity', '口腔', (u, v, d) => d < 1 && [180 + v * 4, 68 + v * 3, 89 + v * 4, 255]);
  pose('tongue', '舌尖', (u, v) => Math.hypot(u / 9, (v - 7) / 5) < 1 && [255, 152, 163, 250], 'mouth_cavity');
  pose('teeth', '上齿', (u, v) => Math.hypot(u / 9, (v + 4) / 2.2) < 1 && [255, 250, 246, 240], 'mouth_cavity');
  pose('lip_open', '开口唇线', (u, v, d) => Math.abs(1 - d) < .075 && [154, 72, 78, 195]);
  pose('pout', '嘟嘴', (u, v) => {
    const d = Math.hypot(u / 5.6, v / 5);
    if (d <= 1) return d > .82 ? [164, 81, 91, 204] : [225 + 4 * v, 122 + v * 4, 140 + v * 3, 255];
  });
  add('mouth_closed', '浅笑唇线', 'face', cut(features, [412, 299, 449, 312],
    (x, y, r, g) => 1 - smoothstep(182, 249, g)), mouth, [8, 4]);
}

function assemble() {
  costume();
  // The headband and cups sit behind the face. Only the snow crystals and
  // feather spray cross the bangs. The gold streamers follow the side lock.
  const snow = (x, y, r, g) => {
    if (x > 381 || y < 90 || y > 230) return 0;
    // Keep the bright rim of the headband and the earcup behind the hair.
    if ((y < 111 && x < 330) || (y > 206 && x < 307)) return 0;
    if (y > 183 && y < 206 && x + 1.18 * y < 512) return 0;
    return smoothstep(85, 142, g);
  };
  const feather = (x, y, r, g, b) => {
    if (x < 545 || y > 216 || (y > 127 && x < 556 + (y - 127) * .39)) return 0;
    return smoothstep(80, 157, g) * (1 - smoothstep(0, 26, r - b));
  };
  const gold = (x, y, r, g, b) => smoothstep(6, 35, r - b) * smoothstep(110, 178, r);
  add('headdress_phones', '头戴耳机', 'accessory', cut(gear, [270, 22, 585, 310],
    (x, y, r, g, b) => {
      if (x < 390) return 1 - snow(x, y, r, g);
      if (x < 545) return 1;
      if (y < 112 || (y < 213 && x > 555 + (y - 127) * .39)) return 0;
      return (1 - feather(x, y, r, g, b)) * (1 - gold(x, y, r, g, b));
    }), [430, 143], [16, 16]);
  add('hair_side_L_streamers', '耳机渐变飘带', 'accessory', cut(gear, [551, 122, 675, 522],
    (x, y, r, g, b) => y > 301 ? 1 : gold(x, y, r, g, b)), [556, 125], [8, 18]);
  add('face_base', '面部底色与腮红', 'head', read('sheet_face_clean'), head, [16, 16]);
  add('nose', '鼻尖', 'face', cut(features, [426, 268, 434, 279],
    (x, y, r, g) => 1 - smoothstep(190, 247, g)), [430, 273], [2, 2]);
  for (const params of eyes) eye(params);
  lips();
  for (const { side, label, brow, center } of eyes) {
    add('brow_' + side, label + '眉', 'face', cut(features, brow,
      (x, y, r, g, b) => smoothstep(-8, 20, b - r)), [center[0], 177], [8, 3]);
  }

  // Vary the parting line from the temples to the cheeks to leave the
  // translucent central fringe intact. Crossfade over the solid hair roots.
  const parting = (x, y) => y - interpPiecewise(x, [
    [315, 173], [332, 194], [355, 275], [491, 275], [519, 188], [537, 172],
  ]);
  const lock = (x, y) => smoothstep(-19, -2, parting(x, y));
  add('hair_side_R', '右鬓发', 'hair', cut(front, [257, 150, 431, 410], lock), [312, 175], [10, 14]);
  add('hair_side_L', '左鬓长发', 'hair', cut(front, [432, 150, 581, 804], lock), [536, 175], [12, 28]);
  add('hair_bangs', '刘海与顶发', 'hair', cut(front, [255, 25, 583, 302],
    (x, y) => 1 - smoothstep(2, 22, parting(x, y))), [431, 101], [18, 16]);
  add('headdress_snow', '雪晶发饰', 'accessory', cut(gear, [275, 87, 385, 233], snow), [317, 165], [8, 8]);
  add('headdress_feathers', '冰羽发饰', 'accessory', cut(gear, [542, 0, 645, 217], feather), [556, 124], [8, 10]);

  const avatar = createEmpty(256, 256);
  for (let y = 0; y < 256; ++y) for (let x = 0; x < 256; ++x) {
    const i = ((18 + Math.floor(y * 1.5)) * W + 240 + Math.floor(x * 1.5)) * 4;
    avatar.data.writeUInt32BE(master.data.readUInt32BE(i), (y * 256 + x) * 4);
  }
  pack.writeAvatar(avatar);
  return pack.commit({
    modelName: '雪景四季 · Shiki', version: '1.1.0', headPivot: head, neckPivot: [432, 375],
    eyeRCenter: eyes[0].center, eyeLCenter: eyes[1].center, mouthCenter: mouth,
    bust: { left: [477, 490], right: [387, 490], radius: [48, 52], amount: .2 },
  }, process.env.SHIKI_DEBUG);
}

try {
  const rig = assemble();
  console.log('Built', rig.modelName, rig.parts.length, 'parts');
} catch (error) {
  pack.abort();
  throw error;
}
