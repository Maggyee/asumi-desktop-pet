/**
 * Long back hair hangs under gravity. Keep the crown attached to the head,
 * then release rotation gradually down the length of the original mesh.
 * Use rest coordinates so the weighting doesn't change as the head rolls.
 */
export function hairDrapeWeight(restY: number, pivotY: number, length: number): number {
  const t = Math.max(0, Math.min(1, (restY - pivotY) / length + 0.18));
  return t * t * (3 - 2 * t);
}

/**
 * Ease outward travel into the available margin, without flattening adjacent
 * vertices against the same edge. The 4% inset includes the pet's 1.06 zoom.
 */
export function easeHairTravel(restX: number, targetX: number, width: number): number {
  const delta = targetX - restX;
  const room = (delta < 0 ? restX : width - restX) - width * 0.04;
  if (room <= 0) return restX;
  const ratio = delta / room;
  return restX + delta / Math.sqrt(1 + ratio * ratio);
}
