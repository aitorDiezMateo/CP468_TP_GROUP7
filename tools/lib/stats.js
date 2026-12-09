// Small descriptive-statistics helpers for the report tables.

const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;

const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Fixed-decimal formatting; "-" for NaN/Infinity. */
const fmt = (v, d = 0) => Number.isFinite(v) ? v.toFixed(d) : '-';

/** 95% Wilson score interval for k successes out of n, as [low, high] in 0..1. */
function wilson(k, n) {
  if (!n) return [NaN, NaN];
  const z = 1.96, p = k / n, d = 1 + z * z / n;
  const centre = (p + z * z / (2 * n)) / d;
  const half = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

module.exports = { mean, median, fmt, wilson };
