// Where a resume (or a restore after a token refresh) may seek, given the
// length of the video actually loaded. Universal and pure.
//
// A saved position can lie past the end of the video now playing: the
// episode's video was replaced with a shorter cut (#542) while the viewer
// was away — or mid-episode, when the refresh swaps in the new asset.
// Seeking there would end the episode at once: `ended`, an auto-advance and
// a `completed` save the viewer never earned. Such a position is moved to a
// few seconds before the end instead.

/** How far before the end a clamped position lands. */
export const RESUME_END_MARGIN_SECONDS = 5;

export function clampResumeToDuration(
  positionSeconds: number,
  durationSeconds: number,
): number {
  if (
    Number.isFinite(durationSeconds) &&
    durationSeconds > 0 &&
    positionSeconds >= durationSeconds - 1
  ) {
    return Math.max(0, durationSeconds - RESUME_END_MARGIN_SECONDS);
  }
  return positionSeconds;
}
