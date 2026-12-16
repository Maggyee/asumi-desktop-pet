// node scripts/recipes/asumi.recipe.mjs [--school]
import { FULL_HEIGHT, lowerBody, TORSO_END } from './asumiFullBody.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PNG } from 'pngjs';
import {
  assertSourcesExist, createAtomicPackWriter, alphaBounds,
  clamp,
  createEmpty,
  extractLayerAlpha,
  interpPiecewise,
  loadRequiredPng,
  smoothstep,
} from '../rigkit/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const school = process.argv.includes('--school');
const packId = school ? 'asumi_school' : 'asumi';
const SRC_DIR = process.env.ASUMI_SRC_DIR || path.join(REPO_ROOT, 'assets-src', packId);
const OUT_DIR = path.join(REPO_ROOT, 'public', 'characters', packId);
const DEBUG_DIR = process.env.ASUMI_DEBUG_DIR || path.join(SRC_DIR, '_debug');

const W = 864;
const H = 1152;

const REQUIRED_SHEETS = [
  'master_front.png',
  'sheet_back_hair.png',
  'sheet_front_hair.png',
  'sheet_face_clean.png',
  'sheet_face_features.png',
  'sheet_body_under.png',
  'sheet_skirt.png',
  'sheet_body_full.png',
  ...(school ? ['sheet_headgear.png', 'sheet_vest_bow.png'] : ['sheet_cape.png']),
];

assertSourcesExist(SRC_DIR, REQUIRED_SHEETS);

const master = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'master_front.png', W, H), { label: 'master_front.png', mode: 'native' });
const backHairSrc = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'sheet_back_hair.png', W, H), { label: 'sheet_back_hair.png', mode: 'native' });
const frontHairSrc = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'sheet_front_hair.png', W, H), { label: 'sheet_front_hair.png', mode: 'native' });
const faceClean = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'sheet_face_clean.png', W, H), { label: 'sheet_face_clean.png', mode: 'native' });
const faceFeat = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'sheet_face_features.png', W, H), { label: 'sheet_face_features.png', mode: 'native' });
const bodyUnder = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'sheet_body_under.png', W, H), { label: 'sheet_body_under.png', mode: 'native' });
const skirtSrc = extractLayerAlpha(loadRequiredPng(SRC_DIR, 'sheet_skirt.png', W, H), { label: 'sheet_skirt.png', mode: 'native' });
function outfitSheet(label) {
  return extractLayerAlpha(loadRequiredPng(SRC_DIR, label, W, H), { label, mode: 'native' });
}
const capeSrc = school ? null : outfitSheet('sheet_cape.png');
fs.mkdirSync(DEBUG_DIR, { recursive: true });

function getPx(png, x, y) {
  const cx = clamp(Math.round(x), 0, png.width - 1);
  const cy = clamp(Math.round(y), 0, png.height - 1);
  const i = (cy * png.width + cx) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
}

function blendPx(dst, x, y, r, g, b, a) {
  if (x < 0 || x >= dst.width || y < 0 || y >= dst.height || a <= 0) return;
  const i = (y * dst.width + x) * 4;
  const sa = clamp(a, 0, 255) / 255;
  const da = dst.data[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 1e-6) return;
  dst.data[i] = Math.round((r * sa + dst.data[i] * da * (1 - sa)) / oa);
  dst.data[i + 1] = Math.round((g * sa + dst.data[i + 1] * da * (1 - sa)) / oa);
  dst.data[i + 2] = Math.round((b * sa + dst.data[i + 2] * da * (1 - sa)) / oa);
  dst.data[i + 3] = Math.round(clamp(oa * 255, 0, 255));
}

function compositeOnto(dst, src) {
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4;
      const a = src.data[i + 3];
      if (a > 0) blendPx(dst, x, y, src.data[i], src.data[i + 1], src.data[i + 2], a);
    }
  }
}

function copyFiltered(src, fn) {
  const out = createEmpty(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const a = src.data[i + 3];
      if (a === 0) continue;
      const res = fn(x, y, src.data[i], src.data[i + 1], src.data[i + 2], a, i);
      if (!res) continue;
      if (Array.isArray(res)) {
        out.data[i] = res[0];
        out.data[i + 1] = res[1];
        out.data[i + 2] = res[2];
        out.data[i + 3] = res[3];
      } else {
        const mult = typeof res === 'number' ? clamp(res, 0, 1) : 1;
        out.data[i] = src.data[i];
        out.data[i + 1] = src.data[i + 1];
        out.data[i + 2] = src.data[i + 2];
        out.data[i + 3] = Math.round(a * mult);
      }
    }
  }
  return out;
}

/** 4x supersampled vector rasterizer for tiny crisp facial micro-parts */
function renderSS4(x0, y0, x1, y1, sampleFn) {
  const out = createEmpty(W, H);
  const offsets = [0.125, 0.375, 0.625, 0.875];
  for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++) {
    for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++) {
      let rSum = 0, gSum = 0, bSum = 0, aSum = 0;
      for (const oy of offsets) {
        for (const ox of offsets) {
          const s = sampleFn(x + ox, y + oy);
          if (s && s[3] > 0) {
            const a = s[3] / 255;
            rSum += s[0] * a;
            gSum += s[1] * a;
            bSum += s[2] * a;
            aSum += a;
          }
        }
      }
      if (aSum > 0.001) {
        const i = (y * W + x) * 4;
        out.data[i] = Math.round(clamp(rSum / aSum, 0, 255));
        out.data[i + 1] = Math.round(clamp(gSum / aSum, 0, 255));
        out.data[i + 2] = Math.round(clamp(bSum / aSum, 0, 255));
        out.data[i + 3] = Math.round(clamp((aSum / 16) * 255, 0, 255));
      }
    }
  }
  return out;
}

// =========================================================================
// 1. BODY & ARMS SEPARATION (sheet_body_under.png)
// =========================================================================
// Measured exact gap between sleeves/hands and torso/thighs down to y=920:
// y=580: L<=328 | torso 336..527 | R>=534
// y=740: L<=271 | torso 301..562 | R>=592
// y=800: L<=247 | thigh 290..573 | R>=615
// y=840: L<=208 | thigh 285..578 | R>=655
// y=880: L<=159 | thigh 284..579 | R>=704
const schoolEdge = y => interpPiecewise(y, [
  [380, 318], [450, 329], [540, 337], [565, 338], [600, 334],
  [660, 319], [700, 305], [740, 290], [800, 270], [850, 242],
]);
const cutLeftX = (y) => school ? schoolEdge(y) : interpPiecewise(y, [
  [380, 326],
  [440, 336],
  [520, 335],
  [580, 332],
  [660, 318],
  [740, 286],
  [800, 268],
  [840, 246],
  [880, 221],
  [940, 221],
]);
const cutRightX = (y) => school ? W - schoolEdge(y) : interpPiecewise(y, [
  [380, 538],
  [440, 528],
  [520, 529],
  [580, 531],
  [660, 545],
  [740, 577],
  [800, 594],
  [840, 616],
  [880, 641],
  [940, 641],
]);

// Arms keep a generous +14px tuck behind the torso & cape only above the armpit (y < 565)
const armR = copyFiltered(bodyUnder, (x, y) => {
  if (y < (school ? 355 : 385) || y > 915) return 0;
  const cx = cutLeftX(y);
  const overlap = school ? 16 * (1 - smoothstep(480, 556, y)) : y < 565 ? 14 : 0;
  if (x <= cx + overlap - 5) return 1;
  if (x >= cx + overlap + 3) return 0;
  return 1 - smoothstep(cx + overlap - 5, cx + overlap + 3, x);
});

const armL = copyFiltered(bodyUnder, (x, y) => {
  if (y < (school ? 355 : 385) || y > 915) return 0;
  const cx = cutRightX(y);
  const overlap = school ? 16 * (1 - smoothstep(480, 556, y)) : y < 565 ? 14 : 0;
  if (x >= cx - overlap + 5) return 1;
  if (x <= cx - overlap - 3) return 0;
  return smoothstep(cx - overlap - 3, cx - overlap + 5, x);
});

const bodyInner = copyFiltered(bodyUnder, (x, y) => {
  if (y < (school ? 367 : 395)) return 1; // extended neck + collar
  if (y > TORSO_END) return 0;
  const lx = cutLeftX(y);
  const rx = cutRightX(y);
  const fl = smoothstep(lx - 3, lx + 3, x);
  const fr = 1 - smoothstep(rx - 3, rx + 3, x);
  return fl * fr;
});

// Soft crescent jaw shadow clipped onto body_inner
const neckShadow = renderSS4(398, 342, 466, 384, (x, y) => {
  const dx = (x - 432) / 26;
  const dy = (y - 356) / 14;
  const d = Math.hypot(dx, dy);
  if (d >= 1) return null;
  const a = (1 - smoothstep(0.25, 1.0, d)) * 0.42;
  return [195, 132, 128, Math.round(a * 255)];
});

// =========================================================================
// 2. CAPE BOW & TWO POM-POM STRAPS (extracted from master_front vs sheet_cape)
// =========================================================================
// Bow region: x in [355..510], y in [408..575]
// Exclude central pearl button at (430, 456, r=9) and (428, 520, r=10)
function isBowPixel(x, y) {
  if (school) return false;
  if (x < 354 || x > 512 || y < 406 || y > 576) return false;
  // Exclude hair strands
  if (getPx(frontHairSrc, x, y)[3] > 28) return false;
  // Exclude top-center black turtleneck V notch (y < 424 and dark)
  const [mr, mg, mb, ma] = getPx(master, x, y);
  if (ma < 20) return false;
  if (y < 426 && mr < 120 && mg < 120 && mb < 120) return false;
  // Exclude small pearl button 1 right below knot: center (431, 456), radius 11
  if (Math.hypot(x - 431, y - 456) < 11.5) return false;
  // Exclude small pearl button 2 lower center: center (428, 520), radius 12
  if (Math.hypot(x - 428, y - 520) < 12.5) return false;

  // Two fluffy white pom-poms (explicit smooth ellipses matching master_front pom-poms!)
  const dPomR = Math.hypot((x - 404) / 16.5, (y - 548) / 16.5);
  const dPomL = Math.hypot((x - 458) / 16.5, (y - 549) / 16.5);
  if (dPomR < 1.0 || dPomL < 1.0) return true;

  // Color diff vs clean cape + warm cream/beige hue check
  const [cr, cg, cb] = getPx(capeSrc, x, y);
  const diff = Math.abs(mr - cr) + Math.abs(mg - cg) + Math.abs(mb - cb);
  const isWarmCream = (mr - mb > 16 && mr > 135) || (mr > mb + 10 && mg > mb + 3 && mr > 110);
  // Keep bow & cords (warm beige/cream + crisp brown-gold outlines, avoid lavender cape bleed)
  if (diff > 36 && isWarmCream) return true;
  if (diff > 62 && mr >= mb - 2 && y >= 412 && y <= 555 && x >= 365 && x <= 498) return true;
  return false;
}

// Clean up any isolated noise via 3x3 neighbor count
const bowMask = new Uint8Array(W * H);
for (let y = 406; y <= 576; y++) {
  for (let x = 354; x <= 512; x++) {
    if (isBowPixel(x, y)) bowMask[y * W + x] = 1;
  }
}
const bowMaskClean = new Uint8Array(W * H);
for (let y = 407; y <= 575; y++) {
  for (let x = 355; x <= 511; x++) {
    if (!bowMask[y * W + x]) continue;
    let cnt = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        cnt += bowMask[(y + dy) * W + (x + dx)];
      }
    }
    if (cnt >= 4) bowMaskClean[y * W + x] = 1;
  }
}

// Split bow into:
// - collar_bow: upper knot & loops (y <= 474, excluding cords below y=458 inside x=[406..455])
// - strap_R (left hanging cord + left pom-pom): x < 432, y >= 442 (feathered root under knot y=442..452)
// - strap_L (right hanging cord + right pom-pom): x >= 432, y >= 442 (feathered root under knot y=442..452)
const collarBow = createEmpty(W, H);
const strapR = createEmpty(W, H);
const strapL = createEmpty(W, H);

for (let y = 406; y <= 576; y++) {
  for (let x = 354; x <= 512; x++) {
    if (!bowMaskClean[y * W + x]) continue;
    const i = (y * W + x) * 4;
    const [r, g, b, a] = [master.data[i], master.data[i + 1], master.data[i + 2], master.data[i + 3]];

    // Pom-pom soft outer edge feather
    const dPomR = Math.hypot((x - 404) / 16.5, (y - 548) / 16.5);
    const dPomL = Math.hypot((x - 458) / 16.5, (y - 549) / 16.5);
    let edgeAlpha = a;
    if (y > 528) {
      const dp = x < 432 ? dPomR : dPomL;
      if (dp > 0.85) edgeAlpha = Math.round(a * (1 - smoothstep(0.85, 1.0, dp)));
    }

    // Knot & loops vs hanging cords
    const inCordZone = y > 450 && x > 382 && x < 480 && (
      (y > 475) ||
      (x > 406 && x < 456 && y > 450)
    );

    if (!inCordZone && y <= 482) {
      collarBow.data[i] = r;
      collarBow.data[i + 1] = g;
      collarBow.data[i + 2] = b;
      collarBow.data[i + 3] = edgeAlpha;
    }
    if (inCordZone || (y >= 440 && y <= 452 && x >= 418 && x <= 446)) {
      const rootFade = y < 450 ? smoothstep(440, 450, y) : 1;
      const target = x < 432 ? strapR : strapL;
      target.data[i] = r;
      target.data[i + 1] = g;
      target.data[i + 2] = b;
      target.data[i + 3] = Math.round(edgeAlpha * rootFade);
    }
  }
}

// =========================================================================
// 3. FRONT HAIR SPLIT: bow_head_L, hair_side_R, hair_side_L, hair_bangs
// =========================================================================
// Navy head bow on viewer's right (x >= 522, y in [188..325], dark indigo-navy)
const isNavyBow = (x, y, r, g, b, a) => {
  if (school) return false;
  if (a < 15) return false;
  if (x < 520 || x > 585 || y < 185 || y > 335) return false;
  // Ice-blue hair is very bright (R>155, G>175, B>215); navy bow is dark (R<135, G<135, B<185)
  const lum = 0.299 * r + 0.587 * g + 0.114 * b;
  return lum < 145 && b >= r - 5;
};

const bowHeadL = copyFiltered(frontHairSrc, (x, y, r, g, b, a) => (isNavyBow(x, y, r, g, b, a) ? 1 : 0));

// Left & right long framing side strands (from y=195 down to y=515, feathered smoothly into crown at y=195..238)
// Viewer's left (hair_side_R): x < 395, y >= 195
// Viewer's right (hair_side_L): x > 468, y >= 195 (excluding navy bow)
const hairSideR = copyFiltered(frontHairSrc, (x, y, r, g, b, a) => {
  if (x > 395 || y < 192) return 0;
  // Separate cleanly from bangs inner strands around x=362..386
  const xCut = interpPiecewise(y, [[192, 368], [240, 376], [285, 386], [340, 395]]);
  if (x > xCut) return 0;
  const fx = 1 - smoothstep(xCut - 8, xCut, x);
  const fy = smoothstep(192, 232, y);
  return fx * fy;
});

const hairSideL = copyFiltered(frontHairSrc, (x, y, r, g, b, a) => {
  if (x < 468 || y < 192) return 0;
  if (isNavyBow(x, y, r, g, b, a)) return 0;
  const xCut = interpPiecewise(y, [[192, 496], [240, 488], [285, 478], [340, 468]]);
  if (x < xCut) return 0;
  const fx = smoothstep(xCut, xCut + 8, x);
  const fy = smoothstep(192, 232, y);
  return fx * fy;
});

const hairBangs = copyFiltered(frontHairSrc, (x, y, r, g, b, a) => {
  if (isNavyBow(x, y, r, g, b, a)) return 0;
  let alphaMult = 1;
  // Soft galgame translucent bangs tips specifically over the eye openings (matching master_front.png!)
  if (y >= 214 && y <= 274) {
    const inEyeR = x >= 352 && x <= 414;
    const inEyeL = x >= 450 && x <= 512;
    if (inEyeR || inEyeL) {
      const ecx = inEyeR ? 383 : 481;
      const dx = Math.abs(x - ecx) / 31;
      const dy = smoothstep(214, 234, y) * (1 - smoothstep(258, 274, y));
      const eyeMask = (1 - smoothstep(0.65, 1.0, dx)) * dy;
      alphaMult *= (1 - eyeMask * 0.34); // gentle 66% wispy translucency right over eyes
    }
  }
  // Remove lower hanging side strands (below y=232 on outer flanks) so they don't duplicate
  if (y > 225) {
    const lCut = interpPiecewise(y, [[225, 360], [260, 376], [305, 395]]);
    const rCut = interpPiecewise(y, [[225, 504], [260, 488], [305, 469]]);
    if (y > 305) return 0;
    const fl = smoothstep(lCut - 8, lCut + 2, x);
    const fr = 1 - smoothstep(rCut - 2, rCut + 8, x);
    const fadeTop = smoothstep(225, 250, y);
    return alphaMult * (1 - fadeTop * (1 - fl * fr));
  }
  return alphaMult;
});

// =========================================================================
// 4. EARS (subtle pale anime ears tucked behind cheeks with negative X parallax)
// =========================================================================
function makeEar(isLeft) {
  // isLeft = true -> viewer's right (x ~ 526), isLeft = false -> viewer's left (x ~ 338)
  const cx = isLeft ? 526 : 338;
  const cy = 268;
  return renderSS4(cx - 18, cy - 26, cx + 18, cy + 26, (x, y) => {
    const sx = isLeft ? (x - cx) : (cx - x);
    const sy = y - cy;
    const nx = sx / 12;
    const ny = sy / 21;
    const d = Math.hypot(nx - 0.1 * ny, ny);
    if (d > 1.0) return null;
    if (d > 0.86) return [192, 134, 126, 220]; // soft warm outline
    // soft inner ear shadow
    const inShadow = Math.hypot((sx - 1) / 5.5, (sy + 1) / 10.5);
    if (inShadow < 1.0) {
      const t = 1 - smoothstep(0.2, 1.0, inShadow);
      return [
        Math.round(255 - t * 22),
        Math.round(234 - t * 38),
        Math.round(220 - t * 36),
        255,
      ];
    }
    return [255, 239, 225, 255];
  });
}
const earR = makeEar(false);
const earL = makeEar(true);

// =========================================================================
// 5. FACIAL MICRO-LAYERS — 100% REAL PAINTED PIXELS FROM sheet_face_features.png
//    (Preserves authentic Madosoft / Nishiki Asumi brushwork with zero clipart look!)
// =========================================================================
function featDiff(x, y) {
  const [r1, g1, b1, a1] = getPx(faceFeat, x, y);
  const [r2, g2, b2, a2] = getPx(faceClean, x, y);
  if (a1 < 20) return 0;
  if (a2 < 20) return 255;
  return Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2);
}

/** Unmixes a real painted feature pixel against clean skin so anti-aliased edges stay 100% faithful. */
function matteOverSkin(x, y, diffLo = 14, diffHi = 52) {
  const [r1, g1, b1, a1] = getPx(faceFeat, x, y);
  const [r2, g2, b2, a2] = getPx(faceClean, x, y);
  if (a1 < 20) return null;
  const d = a2 < 20 ? 255 : (Math.abs(r1 - r2) + Math.abs(g1 - g2) + Math.abs(b1 - b2));
  if (d <= diffLo) return null;
  const alpha = clamp((d - diffLo) / (diffHi - diffLo), 0, 1);
  // Subtle foreground color unmix on soft semi-transparent edge pixels (prevents pale skin halo)
  const unmixA = Math.max(0.35, alpha);
  const fr = clamp(Math.round(r2 + (r1 - r2) / unmixA), 0, 255);
  const fg = clamp(Math.round(g2 + (g1 - g2) / unmixA), 0, 255);
  const fb = clamp(Math.round(b2 + (b1 - b2) / unmixA), 0, 255);
  return [fr, fg, fb, Math.round(alpha * 255)];
}

function keepLargestComponent(png, x0, y0, x1, y1, alphaThr = 20) {
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const visited = new Uint8Array(bw * bh);
  let best = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const bi = (y - y0) * bw + (x - x0);
      if (visited[bi]) continue;
      if (png.data[(y * W + x) * 4 + 3] <= alphaThr) continue;
      const comp = [];
      const q = [[x, y]];
      visited[bi] = 1;
      while (q.length) {
        const [cx0, cy0] = q.pop();
        comp.push([cx0, cy0]);
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx0 + dx;
            const ny = cy0 + dy;
            if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
            const nbi = (ny - y0) * bw + (nx - x0);
            if (visited[nbi]) continue;
            if (png.data[(ny * W + nx) * 4 + 3] > alphaThr) {
              visited[nbi] = 1;
              q.push([nx, ny]);
            }
          }
        }
      }
      if (comp.length > best.length) best = comp;
    }
  }
  const keep = new Uint8Array(bw * bh);
  for (const [x, y] of best) keep[(y - y0) * bw + (x - x0)] = 1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!keep[(y - y0) * bw + (x - x0)]) {
        png.data[(y * W + x) * 4 + 3] = 0;
      }
    }
  }
}

// 5a. 100% REAL painted delicate ice-blue eyebrows from sheet_face_features.png
const browR = copyFiltered(faceFeat, (x, y) => {
  if (x < 342 || x > 416 || y < 186 || y > 218) return 0;
  return matteOverSkin(x, y, 12, 42);
});
const browL = copyFiltered(faceFeat, (x, y) => {
  if (x < 448 || x > 522 || y < 186 || y > 218) return 0;
  return matteOverSkin(x, y, 12, 42);
});

// 5b. 100% REAL painted delicate nose from sheet_face_features.png
const nose = copyFiltered(faceFeat, (x, y) => {
  if (x < 424 || x > 440 || y < 276 || y > 294) return 0;
  return matteOverSkin(x, y, 10, 36);
});

// 5c. 100% REAL painted delicate closed smile from sheet_face_features.png
const mouthClosed = copyFiltered(faceFeat, (x, y) => {
  if (x < 408 || x > 456 || y < 312 || y > 334) return 0;
  return matteOverSkin(x, y, 10, 38);
});

// 5d. 100% REAL painted 7-Layer Eye Separation from sheet_face_features.png!
// Measured pixel map of Eye R (cx=382) / Eye L (cx=482):
// - Crease:      y = 224..229
// - Upper lash:  y = 229..241 (center, including painted lavender-pink sheen!) + outer wing down to y = 254
// - Iris:        x = cx ± 17.5, y = 240..272 (extended 3px up behind lash to y=237 so gaze-down never shows white gap)
// - Sclera:      strictly bounded by y=239..272, outer corner cx ± 24, inner corner cx ∓ 21
// - Lower lash:  y = 271..276 directly beneath iris
function extractEyeLayers(isLeft) {
  const cx = isLeft ? 482 : 382;
  const dirOuter = isLeft ? 1 : -1;
  const xMin = isLeft ? 448 : 344;
  const xMax = isLeft ? 520 : 416;

  // 1) Exact clean white sclera matched to the real eye opening (y=239..272, tucked inside real upper/lower lashes)
  const sclera = renderSS4(xMin, 232, xMax, 278, (x, y) => {
    const dxOut = (x - cx) * dirOuter;
    const rx = dxOut >= 0 ? 23.8 : 21.0;
    const nx = dxOut / rx;
    if (Math.abs(nx) >= 1.0) return null;
    const taper = Math.sqrt(Math.max(0, 1 - nx * nx));
    // Match exact real lash contour: top sits at y=239 (under lash), bottom at y=272.5 (on lower lash)
    const uY = 255.8 - 16.8 * Math.pow(taper, 0.62) + 1.4 * nx;
    const lY = 256.0 + 16.5 * Math.pow(taper, 0.72) - 0.6 * nx;
    if (y <= uY || y >= lY) return null;
    const eTop = smoothstep(uY, uY + 1.4, y);
    const eBot = 1 - smoothstep(lY - 1.4, lY, y);
    const eSide = 1 - smoothstep(0.84, 1.0, Math.abs(nx));
    const a = eTop * eBot * eSide;
    // Soft upper eyelid shadow matching real artwork
    const topFrac = clamp((y - uY) / Math.max(1, lY - uY), 0, 1);
    const topShade = 1 - smoothstep(0.0, 0.25, topFrac);
    return [
      Math.round(255 - topShade * 20),
      Math.round(255 - topShade * 18),
      Math.round(255 - topShade * 10),
      Math.round(a * 255),
    ];
  });

  // 2) 100% REAL painted Iris & real specular highlight from sheet_face_features.png (ZERO fake procedural rim!)
  const iris = createEmpty(W, H);
  const hlMain = createEmpty(W, H);
  const hlSub = createEmpty(W, H);
  const hlHoleMask = new Uint8Array(W * H);

  for (let y = 236; y <= 274; y++) {
    for (let x = cx - 20; x <= cx + 20; x++) {
      const nx = (x - cx) / 17.8;
      const ny = (y - 255.5) / 17.6;
      const d = Math.pow(Math.abs(nx) ** 2.6 + Math.abs(ny) ** 2.6, 1 / 2.6);
      if (d > 1.05) continue;

      const edgeMask = 1 - smoothstep(0.92, 1.05, d);
      const i = (y * W + x) * 4;

      // Sample real iris pixels (clamping top 3px extension y=236..239 to y=240 so looking down never opens a white gap)
      const sy = Math.max(240, y);
      const [r, g, b, a] = getPx(faceFeat, x, sy);
      if (a < 30) continue;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      // Real white specular highlight sits on left side of each iris: x in [cx-18..cx-7], y in [249..263]
      const inMainHl = x >= cx - 19 && x <= cx - 6 && y >= 248 && y <= 264;
      if (d > 0.88 && !inMainHl && lum > 220 && sat < 24) continue;

      if (inMainHl && lum > 115 && sat < 75) {
        if (lum > 145 && sat < 65) {
          const ha = clamp((lum - 135) / 85, 0, 1);
          hlMain.data[i] = 255;
          hlMain.data[i + 1] = 255;
          hlMain.data[i + 2] = 255;
          hlMain.data[i + 3] = Math.round(ha * 255 * edgeMask);
        }
        hlHoleMask[y * W + x] = 1;
        iris.data[i + 3] = Math.round(255 * edgeMask);
      } else {
        iris.data[i] = r;
        iris.data[i + 1] = g;
        iris.data[i + 2] = b;
        iris.data[i + 3] = Math.round(255 * edgeMask);
      }
    }
  }

  // Mirror-inpaint ONLY the tiny real highlight spot inside `iris` using real pixels from the opposite side of the iris
  for (let y = 248; y <= 264; y++) {
    for (let x = cx - 18; x <= cx - 6; x++) {
      if (!hlHoleMask[y * W + x]) continue;
      const mx = 2 * cx - x;
      const mi = (y * W + mx) * 4;
      const i = (y * W + x) * 4;
      if (iris.data[mi + 3] > 200 && !hlHoleMask[y * W + mx]) {
        iris.data[i] = iris.data[mi];
        iris.data[i + 1] = iris.data[mi + 1];
        iris.data[i + 2] = iris.data[mi + 2];
      } else {
        const tY = clamp((y - 240) / 32, 0, 1);
        iris.data[i] = Math.round(16 + tY * 18);
        iris.data[i + 1] = Math.round(42 + tY * 110);
        iris.data[i + 2] = Math.round(62 + tY * 72);
      }
    }
  }

  // Subtle secondary liquid glint (very delicate, never overpowering the real painted iris!)
  const hlSubOverlay = renderSS4(cx - 14, 244, cx + 14, 270, (x, y) => {
    const dPin = Math.hypot(x - (cx + 8.5), y - 249.5);
    if (dPin < 1.8) {
      return [245, 255, 252, Math.round((1 - smoothstep(0.7, 1.8, dPin)) * 160)];
    }
    return null;
  });
  compositeOnto(hlSub, hlSubOverlay);

  // 3) 100% REAL painted Upper Eyelashes from sheet_face_features.png (INCLUDING the painted lavender-pink lash sheen!)
  const lashesUpper = createEmpty(W, H);
  for (let y = 229; y <= 255; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const dxOut = (x - cx) * dirOuter;
      // Strict upper-arch boundary measured directly from ASCII pixel map:
      // Center over iris (dxOut in -17..+17): keep ALL real lash + sheen pixels up to y=240.5 (never touches iris body below 241!)
      // Outer corner wing (dxOut > 17): curve gently down to y=254 along the real outer lash
      // Inner corner (dxOut < -17): down to y=246
      let maxY;
      if (dxOut > 17.5) {
        maxY = interpPiecewise(dxOut, [[17.5, 241], [21, 247], [25, 253], [30, 255]]);
      } else if (dxOut < -17.5) {
        maxY = interpPiecewise(-dxOut, [[17.5, 241], [23, 246]]);
      } else {
        maxY = 240.5 + 0.8 * ((dxOut / 17.5) ** 2);
      }
      if (y > maxY) continue;

      const m = matteOverSkin(x, y, 18, 60);
      if (!m) continue;
      // Exclude bright white sclera pixels at the outer/inner corner below y=242
      const [r, g, b, a] = m;
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      if (y > 241 && lum > 175) continue;

      const softBot = 1 - smoothstep(maxY - 1.5, maxY + 0.5, y);
      const i = (y * W + x) * 4;
      lashesUpper.data[i] = r;
      lashesUpper.data[i + 1] = g;
      lashesUpper.data[i + 2] = b;
      lashesUpper.data[i + 3] = Math.round(a * softBot);
    }
  }
  keepLargestComponent(lashesUpper, xMin, 229, xMax, 255, 20);

  // 4) 100% REAL painted Lower Eyelashes from sheet_face_features.png (y=271..277 right at bottom of iris)
  const lashesLower = createEmpty(W, H);
  for (let y = 271; y <= 278; y++) {
    for (let x = cx - 19; x <= cx + 19; x++) {
      const m = matteOverSkin(x, y, 16, 56);
      if (!m) continue;
      const [r, g, b, a] = m;
      // Exclude bright emerald iris glow if slightly bleeding at y=271
      if (y === 271 && g > r + 24) continue;
      const i = (y * W + x) * 4;
      lashesLower.data[i] = r;
      lashesLower.data[i + 1] = g;
      lashesLower.data[i + 2] = b;
      lashesLower.data[i + 3] = a;
    }
  }

  // 5) 100% REAL painted Double Eyelid Crease from sheet_face_features.png (y=223..229)
  const crease = createEmpty(W, H);
  for (let y = 222; y <= 229; y++) {
    for (let x = cx - 22; x <= cx + 22; x++) {
      const m = matteOverSkin(x, y, 10, 42);
      if (!m) continue;
      const [r, g, b, a] = m;
      const i = (y * W + x) * 4;
      crease.data[i] = r;
      crease.data[i + 1] = g;
      crease.data[i + 2] = b;
      crease.data[i + 3] = a;
    }
  }

  // 6) Gentle Happy Closed Eye Arc matched to her soft dark-plum lash tone
  const closed = renderSS4(cx - 30, 238, cx + 30, 272, (x, y) => {
    const dxOut = (x - cx) * dirOuter;
    const u = dxOut / 23.0;
    if (u < -1.0 || u > 1.12) return null;
    const arcY = 257.0 - 7.0 * Math.cos(clamp(u, -1, 1) * Math.PI * 0.50) + (u > 0.85 ? (u - 0.85) * 3.5 : 0);
    const thick = 2.2 * Math.pow(Math.max(0, 1 - 0.60 * u * u), 0.7) + 0.45;
    const dist = Math.abs(y - arcY);
    if (dist > thick + 0.9) return null;
    const a = (1 - smoothstep(thick * 0.4, thick + 0.8, dist))
      * smoothstep(-1.0, -0.82, u)
      * (1 - smoothstep(0.90, 1.12, u));
    return [46, 30, 38, Math.round(a * 245)];
  });

  // 7) Subtle anime Starry Eye Overlay (delicate emerald-white star, not an overpowering sticker!)
  const starry = renderSS4(cx - 20, 236, cx + 20, 274, (x, y) => {
    const dx = x - cx;
    const dy = y - 255.5;
    const s = Math.pow(Math.abs(dx) / 10.5, 0.52) + Math.pow(Math.abs(dy) / 11.5, 0.52);
    if (s < 1.0) {
      const core = 1 - smoothstep(0.0, 0.55, s);
      const glow = 1 - smoothstep(0.42, 1.0, s);
      return [
        Math.round(220 + core * 35),
        Math.round(252 + core * 3),
        Math.round(225 + core * 30),
        Math.round(glow * 230),
      ];
    }
    const d1 = Math.hypot(dx - 7.8, dy + 6.8);
    if (d1 < 2.6) return [255, 250, 210, Math.round((1 - smoothstep(0.8, 2.6, d1)) * 215)];
    return null;
  });

  return { sclera, iris, hlMain, hlSub, starry, lashesLower, lashesUpper, crease, closed };
}

const eyeR = extractEyeLayers(false);
const eyeL = extractEyeLayers(true);

// =========================================================================
// 6. PETITE DELICATE 6-LAYER MOUTH (Proportioned to Nishiki Asumi's dainty face!)
// =========================================================================
const MX = 432.0;
const MY = 323.5;

function mouthOpenSdf(x, y) {
  const nx = (x - MX) / 11.8;
  const topY = MY - 4.8 + 1.2 * nx * nx;
  const botY = MY + 8.6 - 2.6 * nx * nx;
  const midY = (topY + botY) * 0.5;
  const halfH = Math.max(1.5, (botY - topY) * 0.5);
  const ny = (y - midY) / halfH;
  return Math.hypot(nx, ny);
}

const mouthCavity = renderSS4(MX - 18, MY - 10, MX + 18, MY + 14, (x, y) => {
  const d = mouthOpenSdf(x, y);
  if (d >= 1.0) return null;
  const tY = clamp((y - (MY - 5)) / 14, 0, 1);
  // Soft pastel sakura-rose mouth interior matching Madosoft palette (never harsh dark maroon!)
  const r = Math.round(182 + tY * 42);
  const g = Math.round(82 + tY * 36);
  const b = Math.round(92 + tY * 32);
  return [r, g, b, Math.round((1 - smoothstep(0.86, 1.0, d)) * 255)];
});

const mouthTeeth = renderSS4(MX - 14, MY - 8, MX + 14, MY + 2, (x, y) => {
  const dx = (x - MX) / 9.2;
  const dy = (y - (MY - 3.6)) / 2.8;
  const d = Math.hypot(dx, dy);
  if (d >= 1.0 || y > MY - 1.2) return null;
  return [255, 253, 252, Math.round((1 - smoothstep(0.75, 1.0, d)) * 245)];
});

const mouthTongue = renderSS4(MX - 14, MY - 2, MX + 14, MY + 12, (x, y) => {
  const dx = (x - MX) / 8.8;
  const dy = (y - (MY + 5.6)) / 4.8;
  const d = Math.hypot(dx, dy);
  if (d >= 1.0) return null;
  const shade = smoothstep(0.0, 1.0, d);
  return [
    Math.round(255 - shade * 18),
    Math.round(166 - shade * 26),
    Math.round(170 - shade * 20),
    Math.round((1 - smoothstep(0.78, 1.0, d)) * 250),
  ];
});

const mouthLipOpen = renderSS4(MX - 18, MY - 10, MX + 18, MY + 14, (x, y) => {
  const d = mouthOpenSdf(x, y);
  const ring = Math.abs(d - 0.96);
  const thick = y < MY ? 0.13 : 0.08;
  if (ring > thick) return null;
  const a = (1 - smoothstep(thick * 0.35, thick, ring)) * (y < MY ? 215 : 125);
  return [168, 102, 100, Math.round(a)];
});

const mouthPout = renderSS4(MX - 12, MY - 8, MX + 12, MY + 10, (x, y) => {
  const d = Math.hypot((x - MX) / 5.4, (y - (MY + 0.5)) / 5.2);
  if (d >= 1.12) return null;
  if (d > 0.84) {
    const ring = Math.abs(d - 0.96);
    const a = (1 - smoothstep(0.03, 0.15, ring)) * (y < MY + 1 ? 200 : 125);
    return [172, 106, 104, Math.round(a)];
  }
  const tY = clamp((y - (MY - 4)) / 9, 0, 1);
  return [
    Math.round(205 + tY * 45),
    Math.round(112 + tY * 46),
    Math.round(120 + tY * 42),
    255,
  ];
});

// =========================================================================
// 7. Assemble the selected outfit and shared facial rig
// =========================================================================
const capeClean = school ? null : copyFiltered(capeSrc, (x, y, r, g, b, a) => {
  // Carve out the inner neck opening cleanly with a smooth anti-aliased V/U curve so zero white fur pixels jag over the black turtleneck
  if (x >= 384 && x <= 480 && y >= 335 && y <= 416) {
    // Smooth collar U-opening centered at x=432, wider at top (y=350 -> ±38), tapering down to bow knot (y=414 -> ±4)
    const halfW = interpPiecewise(y, [
      [335, 44],
      [360, 42],
      [376, 36],
      [392, 24],
      [405, 13],
      [414, 0],
    ]);
    const dist = Math.abs(x - 432) - halfW;
    if (dist < -1.5) return 0;
    if (dist < 1.5) return smoothstep(-1.5, 1.5, dist);
  }
  return 1;
});

const schoolLayers = [];
const headgear = [];
if (school) {
  const vest = outfitSheet('sheet_vest_bow.png');
  const gear = outfitSheet('sheet_headgear.png');
  // Follow the two inside lapels. Tuck the bow behind the edge of each lapel.
  const bowMask = (x, y) => {
    const half = interpPiecewise(y, [[355, 57], [383, 57], [422, 59], [463, 60], [472, 57]]);
    return y < 472 && Math.abs(x - 431.5) < half && (y < 448 || Math.abs(x - 431.5) < 53);
  };
  schoolLayers.push(
    { id: 'collar_bow', png: copyFiltered(vest, bowMask), name: 'School Ribbon', nameZh: '红色领结', group: 'accessory', mesh: [10, 8], pivot: [.5, .35] },
    { id: 'jacket_torso', png: copyFiltered(vest, (x,y) => !bowMask(x,y)), name: 'School Vest', nameZh: '校服马甲与腰带', group: 'body', mesh: [16, 22], pivot: [.5, .36] }
  );
  headgear.push({ id: 'headdress_cat', png: gear, name: 'Cat Ear Headphones', nameZh: '猫耳耳机与侧结', group: 'accessory', mesh: [16, 14], pivot: [.5, .1] });
}
const PART_SPECS = [
  { id: 'back_hair', png: backHairSrc, name: 'Back Hair', nameZh: '后发（三段摆锤）', group: 'hair', mesh: [16, 14], pivot: [0.5, 0.175] },
  { id: 'leg_pair', png: lowerBody(SRC_DIR), name: 'Legs and Shoes', nameZh: school ? '连裤袜与皮鞋' : '双腿与冬靴', group: 'body', mesh: [14, 28], pivot: [.5, 860 / H] },
  { id: 'arm_R', png: armR, name: 'Right Arm & Sleeve', nameZh: school ? '右臂与衬衫袖' : '右臂与黑袖', group: 'body', mesh: [10, 14], pivot: [0.375, 0.375] },
  { id: 'arm_L', png: armL, name: 'Left Arm & Sleeve', nameZh: school ? '左臂与衬衫袖' : '左臂与黑袖', group: 'body', mesh: [10, 14], pivot: [0.625, 0.375] },
  { id: 'body_inner', png: bodyInner, name: school ? 'Blouse' : 'Turtleneck', nameZh: school ? '白色衬衫' : '高领内搭', group: 'body', mesh: [16, 36], pivot: [0.5, 0.45] },
  { id: 'neck_shadow', png: neckShadow, name: 'Neck Shadow', nameZh: '下颌颈部阴影', group: 'body', mesh: [6, 4], pivot: [0.5, 0.31], clipBy: 'body_inner' },
  { id: 'skirt_pleated', png: skirtSrc, name: 'Pleated Skirt', nameZh: school ? '校服百褶裙' : '雪花百褶裙', group: 'body', mesh: [16, 14], pivot: [0.5, 0.54] },
  ...(school ? schoolLayers : [
    { id: 'jacket_torso', png: capeClean, name: 'Winter Fur Cape', nameZh: '毛绒冬装斗篷', group: 'body', mesh: [14, 12], pivot: [0.5, 0.35] },
    { id: 'strap_R', png: strapR, name: 'Right Pom-Pom Cord', nameZh: '右毛球挂绳', group: 'accessory', mesh: [4, 12], pivot: [0.493, 0.385] },
    { id: 'strap_L', png: strapL, name: 'Left Pom-Pom Cord', nameZh: '左毛球挂绳', group: 'accessory', mesh: [4, 12], pivot: [0.507, 0.385] },
    { id: 'collar_bow', png: collarBow, name: 'Collar Ribbon Bow', nameZh: '领口米色蝴蝶结', group: 'accessory', mesh: [8, 6], pivot: [0.5, 0.38] },
  ]),
  { id: 'ear_R', png: earR, name: 'Right Ear', nameZh: '右耳', group: 'head', mesh: [4, 4], pivot: [0.391, 0.233] },
  { id: 'ear_L', png: earL, name: 'Left Ear', nameZh: '左耳', group: 'head', mesh: [4, 4], pivot: [0.609, 0.233] },
  { id: 'face_base', png: faceClean, name: 'Clean Face Base', nameZh: '无五官面部基底', group: 'head', mesh: [14, 14], pivot: [0.5, 0.305] },
  { id: 'nose', png: nose, name: 'Nose', nameZh: '鼻尖高视差层', group: 'face', mesh: [2, 2], pivot: [0.5, 0.246] },
  { id: 'eye_R_sclera', png: eyeR.sclera, name: 'Right Eye Sclera', nameZh: '右眼白（遮罩）', group: 'face', mesh: [8, 4], pivot: [0.442, 0.222] },
  { id: 'eye_L_sclera', png: eyeL.sclera, name: 'Left Eye Sclera', nameZh: '左眼白（遮罩）', group: 'face', mesh: [8, 4], pivot: [0.558, 0.222] },
  { id: 'eye_R_iris', png: eyeR.iris, name: 'Right Iris', nameZh: '右翡翠渐变虹膜', group: 'face', mesh: [6, 6], pivot: [0.442, 0.222], clipBy: 'eye_R_sclera' },
  { id: 'eye_L_iris', png: eyeL.iris, name: 'Left Iris', nameZh: '左翡翠渐变虹膜', group: 'face', mesh: [6, 6], pivot: [0.558, 0.222], clipBy: 'eye_L_sclera' },
  { id: 'eye_R_highlight_sub', png: eyeR.hlSub, name: 'Right Eye Sub Highlight', nameZh: '右眼次高光', group: 'face', mesh: [4, 4], pivot: [0.442, 0.222], clipBy: 'eye_R_sclera' },
  { id: 'eye_L_highlight_sub', png: eyeL.hlSub, name: 'Left Eye Sub Highlight', nameZh: '左眼次高光', group: 'face', mesh: [4, 4], pivot: [0.558, 0.222], clipBy: 'eye_L_sclera' },
  { id: 'eye_R_highlight_main', png: eyeR.hlMain, name: 'Right Eye Main Highlight', nameZh: '右眼主高光', group: 'face', mesh: [4, 4], pivot: [0.442, 0.222], clipBy: 'eye_R_sclera' },
  { id: 'eye_L_highlight_main', png: eyeL.hlMain, name: 'Left Eye Main Highlight', nameZh: '左眼主高光', group: 'face', mesh: [4, 4], pivot: [0.558, 0.222], clipBy: 'eye_L_sclera' },
  { id: 'eye_R_starry', png: eyeR.starry, name: 'Right Starry Overlay', nameZh: '右眼星星高光', group: 'face', mesh: [4, 4], pivot: [0.442, 0.222], clipBy: 'eye_R_sclera' },
  { id: 'eye_L_starry', png: eyeL.starry, name: 'Left Starry Overlay', nameZh: '左眼星星高光', group: 'face', mesh: [4, 4], pivot: [0.558, 0.222], clipBy: 'eye_L_sclera' },
  { id: 'eye_R_lashes_lower', png: eyeR.lashesLower, name: 'Right Lower Lashes', nameZh: '右下睫毛', group: 'face', mesh: [6, 2], pivot: [0.442, 0.237] },
  { id: 'eye_L_lashes_lower', png: eyeL.lashesLower, name: 'Left Lower Lashes', nameZh: '左下睫毛', group: 'face', mesh: [6, 2], pivot: [0.558, 0.237] },
  { id: 'eye_R_lashes_upper', png: eyeR.lashesUpper, name: 'Right Upper Lashes', nameZh: '右上睫毛', group: 'face', mesh: [8, 4], pivot: [0.442, 0.212] },
  { id: 'eye_L_lashes_upper', png: eyeL.lashesUpper, name: 'Left Upper Lashes', nameZh: '左上睫毛', group: 'face', mesh: [8, 4], pivot: [0.558, 0.212] },
  { id: 'eye_R_crease', png: eyeR.crease, name: 'Right Eyelid Crease', nameZh: '右双眼皮褶', group: 'face', mesh: [6, 2], pivot: [0.442, 0.199] },
  { id: 'eye_L_crease', png: eyeL.crease, name: 'Left Eyelid Crease', nameZh: '左双眼皮褶', group: 'face', mesh: [6, 2], pivot: [0.558, 0.199] },
  { id: 'eye_R_closed', png: eyeR.closed, name: 'Right Closed Eye', nameZh: '右闭眼笑弧', group: 'face', mesh: [8, 4], pivot: [0.442, 0.222] },
  { id: 'eye_L_closed', png: eyeL.closed, name: 'Left Closed Eye', nameZh: '左闭眼笑弧', group: 'face', mesh: [8, 4], pivot: [0.558, 0.222] },
  { id: 'mouth_cavity', png: mouthCavity, name: 'Mouth Cavity', nameZh: '口腔内部（遮罩）', group: 'face', mesh: [8, 6], pivot: [0.5, 0.28] },
  { id: 'mouth_tongue', png: mouthTongue, name: 'Mouth Tongue', nameZh: '舌头', group: 'face', mesh: [6, 4], pivot: [0.5, 0.286], clipBy: 'mouth_cavity' },
  { id: 'mouth_teeth', png: mouthTeeth, name: 'Upper Teeth', nameZh: '上排贝齿', group: 'face', mesh: [6, 2], pivot: [0.5, 0.276], clipBy: 'mouth_cavity' },
  { id: 'mouth_lip_open', png: mouthLipOpen, name: 'Open Mouth Lips', nameZh: '张嘴唇线', group: 'face', mesh: [8, 6], pivot: [0.5, 0.28] },
  { id: 'mouth_pout', png: mouthPout, name: 'Pout O/U Mouth', nameZh: '嘟嘴 O/U 口型', group: 'face', mesh: [6, 6], pivot: [0.5, 0.28] },
  { id: 'mouth_closed', png: mouthClosed, name: 'Closed Smile Mouth', nameZh: '闭合微笑唇线', group: 'face', mesh: [8, 4], pivot: [0.5, 0.28] },
  { id: 'brow_R', png: browR, name: 'Right Eyebrow', nameZh: '右眉（透眉）', group: 'face', mesh: [8, 2], pivot: [0.442, 0.176] },
  { id: 'brow_L', png: browL, name: 'Left Eyebrow', nameZh: '左眉（透眉）', group: 'face', mesh: [8, 2], pivot: [0.558, 0.176] },
  ...headgear,
  { id: 'hair_side_R', png: hairSideR, name: 'Right Side Lock', nameZh: '右长鬓发（三段摆锤）', group: 'hair', mesh: [10, 14], pivot: [0.40, 0.195] },
  { id: 'hair_side_L', png: hairSideL, name: 'Left Side Lock', nameZh: '左长鬓发（三段摆锤）', group: 'hair', mesh: [10, 14], pivot: [0.60, 0.195] },
  { id: 'hair_bangs', png: hairBangs, name: 'Front Bangs & Crown', nameZh: '前刘海与顶发', group: 'hair', mesh: [14, 12], pivot: [0.5, 0.10] },
  ...(school ? [] : [{ id: 'bow_head_L', png: bowHeadL, name: 'Left Hair Ribbon Bow', nameZh: '侧发深蓝蝴蝶结', group: 'accessory', mesh: [6, 6], pivot: [0.635, 0.185] }]),
];

const sanityNeutral = createEmpty(W, FULL_HEIGHT);
const ALTERNATE_HIDE = new Set(['eye_R_closed', 'eye_L_closed', 'eye_R_starry', 'eye_L_starry', 'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open', 'mouth_pout']);

const writer = createAtomicPackWriter(OUT_DIR, packId, W, FULL_HEIGHT);
try {
  for (const spec of PART_SPECS) {
    if (!alphaBounds(spec.png)) throw new Error('Empty layer: ' + spec.id);
    writer.registerPart({
      ...spec, meshCols: spec.mesh[0], meshRows: spec.mesh[1], pad: 8,
      pivotPx: [Math.round(spec.pivot[0] * W * 10) / 10, Math.round(spec.pivot[1] * H * 10) / 10],
      includeInSanity: false,
    });
    if (!ALTERNATE_HIDE.has(spec.id)) compositeOnto(sanityNeutral, spec.png);
  }

  const rig = {
    modelName: school ? '锦明日海 · 校服' : '锦明日海 Nishiki Asumi · Winter NB3 Live2D',
    version: school ? '1.0.0-school' : '3.1.0-asumi-winter',
    headPivot: [432.0, 353.0],
    neckPivot: [432.0, 392.0],
    eyeLCenter: [482.0, 255.5],
    eyeRCenter: [382.0, 255.5],
    mouthCenter: [432.0, 322.5],
    bust: {
      left: [471.0, 520.0],
      right: [393.0, 520.0],
      radius: [42.0, 42.0],
      amount: 0.25,
    },
  };

  // Generate 256x256 square portrait avatar from master_front centered on her head
  const AV = 256;
  const avatar = createEmpty(AV, AV);
  const cropX0 = school ? 240 : 262, cropY0 = school ? 30 : 56, cropSize = school ? 384 : 340;
  for (let y = 0; y < AV; y++) {
    for (let x = 0; x < AV; x++) {
      const sx = cropX0 + (x / AV) * cropSize;
      const sy = cropY0 + (y / AV) * cropSize;
      const [r, g, b, a] = getPx(master, sx, sy);
      const di = (y * AV + x) * 4;
      avatar.data[di] = r;
      avatar.data[di + 1] = g;
      avatar.data[di + 2] = b;
      avatar.data[di + 3] = a;
    }
  }
  writer.writeAvatar(avatar);
  writer.commit(rig);
} catch (error) {
  writer.abort();
  throw error;
}

// Write sanity composite (on soft pale grey background for easy visual inspection)
const sanityVis = createEmpty(W, FULL_HEIGHT);
for (let i = 0; i < sanityVis.data.length; i += 4) {
  sanityVis.data[i] = 240;
  sanityVis.data[i + 1] = 244;
  sanityVis.data[i + 2] = 250;
  sanityVis.data[i + 3] = 255;
}
compositeOnto(sanityVis, sanityNeutral);
fs.writeFileSync(path.join(DEBUG_DIR, 'sanity_neutral.png'), PNG.sync.write(sanityVis));

// Also write a zoomed face sanity check (neutral + happy open + starry pout)
const faceDebug = createEmpty(720, 260);
faceDebug.data.fill(245);
function blitRegion(src, sx, sy, sw, sh, dx, dy) {
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const si = ((sy + y) * W + (sx + x)) * 4;
      const a = src.data[si + 3] / 255;
      const di = ((dy + y) * faceDebug.width + (dx + x)) * 4;
      faceDebug.data[di] = Math.round(src.data[si] * a + 240 * (1 - a));
      faceDebug.data[di + 1] = Math.round(src.data[si + 1] * a + 244 * (1 - a));
      faceDebug.data[di + 2] = Math.round(src.data[si + 2] * a + 250 * (1 - a));
      faceDebug.data[di + 3] = 255;
    }
  }
}

// Variant 2: Happy closed eyes + open A mouth
const sanityHappy = createEmpty(W, H);
for (const spec of PART_SPECS) {
  if (['eye_R_sclera', 'eye_L_sclera', 'eye_R_iris', 'eye_L_iris', 'eye_R_highlight_main', 'eye_L_highlight_main', 'eye_R_highlight_sub', 'eye_L_highlight_sub', 'eye_R_starry', 'eye_L_starry', 'eye_R_lashes_upper', 'eye_L_lashes_upper', 'eye_R_lashes_lower', 'eye_L_lashes_lower', 'eye_R_crease', 'eye_L_crease', 'mouth_closed', 'mouth_pout'].includes(spec.id)) continue;
  compositeOnto(sanityHappy, spec.png);
}
// Variant 3: Starry eyes + pout mouth
const sanityStarry = createEmpty(W, H);
for (const spec of PART_SPECS) {
  if (['eye_R_closed', 'eye_L_closed', 'mouth_closed', 'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open'].includes(spec.id)) continue;
  compositeOnto(sanityStarry, spec.png);
}

blitRegion(sanityNeutral, 312, 130, 240, 240, 0, 10);
blitRegion(sanityHappy, 312, 130, 240, 240, 240, 10);
blitRegion(sanityStarry, 312, 130, 240, 240, 480, 10);
fs.writeFileSync(path.join(DEBUG_DIR, 'sanity_faces.png'), PNG.sync.write(faceDebug));

console.log(`Built Nishiki Asumi rig successfully: ${PART_SPECS.length} parts -> ${OUT_DIR}`);
console.log('Sanity images written to:', DEBUG_DIR);
