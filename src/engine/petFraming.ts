// Use one projection for rendering, pointer tracking, touch and the speech anchor.
// In close-up, preserve the original sheet's framing within the extended canvas.
export function petFraming(
  rig: {
    canvasWidth: number; canvasHeight: number;
    parts: readonly { bounds: { x: number; y: number; w: number } }[];
  } | null, portraitHeight: number | undefined,
  fullBody: boolean, width: number, height: number,
) {
  const original = { zoom: 1.06, panX: 0, panY: -0.04 };
  if (!rig || !portraitHeight || portraitHeight >= rig.canvasHeight || width <= 0 || height <= 0) return original;
  if (fullBody) return { zoom: 0.96, panX: 0, panY: -0.012 };
  const fit = Math.min(width / rig.canvasWidth, height / rig.canvasHeight);
  // Use the actual silhouette. Wide sleeves need space to swing, and a
  // high ornament can rotate above the crown when the head rolls.
  const center = rig.canvasWidth / 2;
  let reach = 0, top = portraitHeight / 2;
  for (const { bounds } of rig.parts) {
    reach = Math.max(reach, center - bounds.x, bounds.x + bounds.w - center);
    top = Math.min(top, bounds.y);
  }
  const scale = Math.min(
    original.zoom * Math.min(width / rig.canvasWidth, height / portraitHeight),
    width / (2 * (reach + rig.canvasWidth * .07)),
    height * (1 - original.panY) / 2 / (portraitHeight * .535 - top),
  );
  return {
    zoom: scale / fit,
    panX: 0,
    panY: original.panY - (rig.canvasHeight - portraitHeight) * scale / height,
  };
}
