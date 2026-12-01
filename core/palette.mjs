// Shared heatmap colors, sampled at quarter-decibel intervals.
const anchors = [
  [-95, 11, 16, 32],
  [-75, 32, 32, 62],
  [-55, 69, 52, 94],
  [-38, 128, 80, 99],
  [-20, 198, 107, 66],
  [0, 255, 240, 173],
];

const colors = Array.from({ length: 381 }, (_, i) => {
  const db = -95 + i / 4;
  const upper = anchors.findIndex((point) => point[0] >= db);
  const a = anchors[Math.max(0, upper - 1)],
    b = anchors[upper];
  const f = a === b ? 0 : (db - a[0]) / (b[0] - a[0]);
  return Object.freeze(
    [1, 2, 3].map((channel) => Math.round(a[channel] + f * (b[channel] - a[channel]))),
  );
});

/** Return a shared immutable RGB triplet. Image rows and the UI use the same lookup. */
export function colorAt(db) {
  if (!(db > -95)) return colors[0];
  if (db >= 0) return colors[colors.length - 1];
  return colors[Math.round((db + 95) * 4)];
}
