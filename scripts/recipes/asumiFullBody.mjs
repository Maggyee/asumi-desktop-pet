// These sheets keep the original 864x1152 registration and extend it downwards.
// Cut under the skirt, above its shortest hem. No seam crosses a visible knee.
import { createEmpty, extractLayerAlpha, loadRequiredPng } from '../rigkit/index.mjs';

export const FULL_HEIGHT = 1792;
export const TORSO_END = 880;

export function lowerBody(dir) {
  const label = 'sheet_body_full.png';
  const sheet = extractLayerAlpha(loadRequiredPng(dir, label, 864, FULL_HEIGHT), { label, mode: 'native' });
  const legs = createEmpty(sheet.width, FULL_HEIGHT);
  for (let y = 840; y < FULL_HEIGHT; y++) {
    // The hands overlap the top rows on the school and winter sheets.
    const row = y * sheet.width;
    sheet.data.copy(legs.data, (row + 240) * 4, (row + 240) * 4, (row + 624) * 4);
  }
  return legs;
}
