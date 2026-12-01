// Small statistics helpers used by the reporting job.

function mean(values) {
  if (values.length === 0) return NaN;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function median(values) {
  if (values.length === 0) return NaN;
  const mid = Math.floor(values.length / 2);
  if (values.length % 2 === 0) {
    return (values[mid] + values[mid + 1]) / 2;
  }
  return values[mid];
}

function range(values) {
  if (values.length === 0) return NaN;
  return Math.max(...values) - Math.min(...values);
}

module.exports = { mean, median, range };
