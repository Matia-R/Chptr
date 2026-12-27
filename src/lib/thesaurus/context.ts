/** Distance decay for contextual sense ranking. Larger values drop far words faster. */
export const CONTEXT_PROXIMITY_DECAY = 0.55;

export function proximityWeight(
  distance: number,
  decay = CONTEXT_PROXIMITY_DECAY,
): number {
  return 1 / (1 + decay * Math.max(0, distance));
}
