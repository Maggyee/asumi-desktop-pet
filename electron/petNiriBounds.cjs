'use strict';

// niri reports logical, output-local coordinates, including fractional pixels.
// Electron's Wayland toplevel bounds have no usable origin.
function windowBounds(window) {
  const layout = window?.layout;
  const pos = layout?.tile_pos_in_workspace_view;
  const size = layout?.window_size;
  if (!window?.is_floating || !Number.isInteger(window.id) || !pos || !size) return null;
  const x = pos[0] + (layout.window_offset_in_tile?.[0] ?? 0);
  const y = pos[1] + (layout.window_offset_in_tile?.[1] ?? 0);
  const [width, height] = size;
  if (![x, y].every(Number.isFinite) || ![width, height].every(v => Number.isInteger(v) && v > 0)) return null;
  return { x, y, width, height, source: 'niri' };
}

function savedBounds(saved, display) {
  // Ignore legacy Electron (0,0) placeholders. A real (0,0) is valid.
  if (saved?.source !== 'niri') return null;
  const { x, y, width, height } = saved;
  if (![x, y].every(Number.isFinite) ||
      ![width, height].every(v => Number.isInteger(v) && v > 0 && v <= 16384)) return null;
  // Leave deliberately cropped poses alone, but recover if the display shrank.
  const visibleWidth = Math.min(x + width, display.width) - Math.max(x, 0);
  const visibleHeight = Math.min(y + height, display.height) - Math.max(y, 0);
  if (visibleWidth < Math.min(width, 96) || visibleHeight < Math.min(height, 96)) return null;
  return { x, y, width, height, source: 'niri' };
}

function sameBounds(a, b) {
  return a?.width === b.width && a.height === b.height &&
    Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01;
}

// The initial floating rule runs after BrowserWindow construction. Resize
// first, since niri can move the window while applying the new dimensions.
function createPlacement(target) {
  let resizeAttempts = 0;
  let moveAttempts = 0;
  return (id, current, send) => {
    const resizeWidth = target.width !== current.width;
    const resizeHeight = target.height !== current.height;
    if ((resizeWidth || resizeHeight) && resizeAttempts < 3) {
      resizeAttempts++;
      if (resizeWidth) send({ SetWindowWidth: { id, change: { SetFixed: target.width } } });
      if (resizeHeight) send({ SetWindowHeight: { id, change: { SetFixed: target.height } } });
      return false;
    }
    const dx = target.x - current.x;
    const dy = target.y - current.y;
    if ((Math.abs(dx) >= 0.01 || Math.abs(dy) >= 0.01) && moveAttempts < 2) {
      moveAttempts++;
      send({ MoveFloatingWindow: { id, x: { AdjustFixed: dx }, y: { AdjustFixed: dy } } });
      return false;
    }
    return true;
  };
}

// On the first switch, retain the user's scale where possible but bring the
// whole frame onto the display. Subsequent switches use the two saved layouts.
function fitOnDisplay(bounds, display) {
  const ratio = Math.min(1, display.width / bounds.width, display.height / bounds.height);
  const width = Math.round(bounds.width * ratio);
  const height = Math.round(bounds.height * ratio);
  const x = Math.max(0, Math.min(bounds.x, display.width - width));
  const y = Math.max(0, Math.min(bounds.y, display.height - height));
  return { x, y, width, height, source: 'niri' };
}

module.exports = { fitOnDisplay, windowBounds, savedBounds, sameBounds, createPlacement };
