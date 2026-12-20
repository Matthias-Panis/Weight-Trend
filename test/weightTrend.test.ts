// Run with: node --test --experimental-strip-types test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeTrend, estimateParams, forecast, daysToGoal } from "../core/weightTrend.ts";

const DAY = 86_400_000;
const T0 = Date.parse("2026-01-01T07:00:00Z");

/** 200 days: lose 0.5 kg/week, plateau, then gain 0.3 kg/week; 30% missed days, a 2-week gap, outliers. */
function synthetic(seed = 42) {
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const data: { time: number; weight: number }[] = [];
  const truth: number[] = [];
  const slope: number[] = [];
  let w = 85;
  for (let d = 0; d < 200; d++) {
    const s = d < 70 ? -0.5 : d < 100 ? 0 : 0.3;
    w += s / 7 + 0.03 * gauss();
    if (d >= 120 && d < 134) continue;
    if (rnd() < 0.3) continue;
    let y = w + 0.6 * gauss();
    if (rnd() < 0.02) y += 4;
    data.push({ time: T0 + d * DAY + rnd() * 3 * 3600_000, weight: y });
    truth.push(w);
    slope.push(s);
  }
  return { data, truth, slope };
}

const rmse = (a: number[], b: number[], skip = 10) =>
  Math.sqrt(a.slice(skip).reduce((s, x, i) => s + (x - b[i + skip]) ** 2, 0) / (a.length - skip));

test("filter beats raw data and EMA on synthetic data", () => {
  const { data, truth } = synthetic();
  const kalman = computeTrend(data).points.map((p) => p.trend);
  let e = data[0].weight;
  const ema = data.map((m, i) => {
    if (i > 0) e += (1 - 0.9 ** ((m.time - data[i - 1].time) / DAY)) * (m.weight - e);
    return e;
  });
  const raw = rmse(data.map((m) => m.weight), truth);
  assert.ok(rmse(kalman, truth) < rmse(ema, truth), "beats EMA");
  assert.ok(rmse(kalman, truth) < 0.5 * raw, "halves the raw error");
});

test("smoother is at least as good as the filter", () => {
  const { data, truth } = synthetic();
  const f = rmse(computeTrend(data).points.map((p) => p.trend), truth);
  const s = rmse(computeTrend(data, { mode: "smooth" }).points.map((p) => p.trend), truth);
  assert.ok(s <= f);
});

test("±2 sd band covers the truth about 95% of the time", () => {
  const { data, truth } = synthetic();
  const pts = computeTrend(data).points;
  let hit = 0;
  for (let i = 10; i < pts.length; i++) if (Math.abs(pts[i].trend - truth[i]) < 2 * pts[i].trendSd) hit++;
  const cover = hit / (pts.length - 10);
  assert.ok(cover > 0.88 && cover <= 1, `coverage ${cover}`);
});

test("slope is recovered at the end", () => {
  const { data } = synthetic();
  const last = computeTrend(data).points.at(-1)!;
  assert.ok(Math.abs(last.slopePerWeek - 0.3) < 0.15, `slope ${last.slopePerWeek}`);
});

test("a big jump is rejected as an outlier", () => {
  const data = Array.from({ length: 30 }, (_, i) => ({ time: T0 + i * DAY, weight: 80 + (i % 2 ? 0.3 : -0.3) }));
  data.push({ time: T0 + 30 * DAY, weight: 86 });
  const last = computeTrend(data).points.at(-1)!;
  assert.equal(last.outlier, true);
  assert.ok(Math.abs(last.trend - 80) < 0.5);
});

test("a lasting jump is accepted after three outliers in a row", () => {
  const data = Array.from({ length: 30 }, (_, i) => ({ time: T0 + i * DAY, weight: 80 }));
  for (let i = 30; i < 40; i++) data.push({ time: T0 + i * DAY, weight: 85 });
  const last = computeTrend(data).points.at(-1)!;
  assert.ok(last.trend > 83, `trend ${last.trend}`);
});

test("edge cases: empty, single, unsorted input", () => {
  assert.equal(computeTrend([]).points.length, 0);
  assert.equal(computeTrend([{ time: "2026-01-01", weight: 80 }]).points[0].trend, 80);
  const pts = computeTrend([
    { time: T0 + DAY, weight: 81 },
    { time: T0, weight: 80 },
  ]).points;
  assert.ok(pts[0].time < pts[1].time);
});

test("estimateParams finds a sensible measurement noise", () => {
  const { data } = synthetic();
  const p = estimateParams(data);
  assert.ok(p.measurementSd > 0.4 && p.measurementSd < 0.8, `sd ${p.measurementSd}`);
});

test("forecast uncertainty grows with time; daysToGoal follows the slope", () => {
  const { data } = synthetic();
  const last = data.at(-1)!.time;
  const a = forecast(data, last + 7 * DAY)!;
  const b = forecast(data, last + 28 * DAY)!;
  assert.ok(b.trendSd > a.trendSd);
  const res = computeTrend(data);
  assert.equal(daysToGoal(res, 70), null); // gaining weight, goal below
  const d = daysToGoal(res, 90);
  assert.ok(d !== null && d > 0);
});

test("estimateParams stays inside its search bounds, also on duplicated readings", () => {
  const { data } = synthetic();
  const doubled = data.flatMap((m) => [m, { ...m }]); // two apps writing the same weigh-in
  for (const d of [data, doubled]) {
    const p = estimateParams(d);
    assert.ok(p.measurementSd >= 0.2 && p.measurementSd <= 1.5, `sd ${p.measurementSd}`);
    assert.ok(p.levelSd >= 0.005 && p.levelSd <= 0.5, `level ${p.levelSd}`);
    assert.ok(p.slopeSd >= 0.0003 && p.slopeSd <= 0.03, `slope ${p.slopeSd}`);
  }
});
