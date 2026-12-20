// Run with: node --test --experimental-strip-types test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { METHODS, computeTrendWith, forecastFromResult } from "../core/methods.ts";
import type { Method } from "../core/methods.ts";

const DAY = 86_400_000;
const T0 = Date.parse("2026-01-01T07:00:00Z");

/** 200 days: lose 0.5 kg/week, plateau, gain 0.3 kg/week; 30% missed days, a 2-week gap, 2% outliers. */
function synthetic(seed = 7) {
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const data: { time: number; weight: number }[] = [];
  const truth: number[] = [];
  let w = 85;
  for (let d = 0; d < 200; d++) {
    w += (d < 70 ? -0.5 : d < 100 ? 0 : 0.3) / 7;
    if ((d >= 120 && d < 134) || rnd() < 0.3) continue;
    let y = w + 0.6 * gauss();
    if (rnd() < 0.02) y += 4;
    data.push({ time: T0 + d * DAY + rnd() * 3 * 3600_000, weight: y });
    truth.push(w);
  }
  return { data, truth };
}

const rmse = (a: number[], b: number[], skip = 15) =>
  Math.sqrt(a.slice(skip).reduce((s, x, i) => s + (x - b[i + skip]) ** 2, 0) / (a.length - skip));

const others = METHODS.map((m) => m.id).filter((id) => id !== "kalman") as Method[];

for (const method of others) {
  for (const mode of ["filter", "smooth"] as const) {
    test(`${method} (${mode}) is much closer to the truth than the raw weigh-ins`, () => {
      const { data, truth } = synthetic();
      const res = computeTrendWith(data, { method, mode });
      assert.equal(res.points.length, data.length);
      const trend = res.points.map((p) => p.trend);
      assert.ok(trend.every(Number.isFinite), "all trend values are numbers");
      const raw = rmse(data.map((m) => m.weight), truth), err = rmse(trend, truth);
      assert.ok(err < raw * 0.75, `${method}: ${err.toFixed(2)} vs raw ${raw.toFixed(2)}`);
    });
  }
}

test("every method flags a single big jump as an outlier", () => {
  const data = Array.from({ length: 40 }, (_, i) => ({ time: T0 + i * DAY, weight: 80 + 0.2 * Math.sin(i) }));
  data[25].weight += 5;
  for (const method of others) {
    const pts = computeTrendWith(data, { method }).points;
    assert.ok(pts[25].outlier, `${method} flags the jump`);
    assert.ok(Math.abs(pts[25].trend - 80) < 0.6, `${method} trend ignores it: ${pts[25].trend}`);
  }
});

test("every method finds the pace of a steady loss", () => {
  const data = Array.from({ length: 60 }, (_, i) => ({ time: T0 + i * DAY, weight: 90 - (0.5 / 7) * i + 0.3 * Math.sin(i * 2.3) }));
  for (const method of others) {
    const last = computeTrendWith(data, { method }).points.at(-1)!;
    assert.ok(Math.abs(last.slopePerWeek + 0.5) < 0.15, `${method}: ${last.slopePerWeek.toFixed(3)} kg/week`);
  }
});

test("empty and tiny inputs, and the forecast", () => {
  for (const method of others) {
    assert.deepEqual(computeTrendWith([], { method }).points, []);
    const one = computeTrendWith([{ time: T0, weight: 80 }], { method });
    assert.equal(one.points[0].trend, 80);
    const f = forecastFromResult(one, T0 + 7 * DAY)!;
    assert.ok(Number.isFinite(f.trend) && f.trendSd > 0);
  }
  assert.equal(forecastFromResult({ points: [], params: METHODS as never, logLikelihood: 0 }, T0), null);
});

test("kalman through computeTrendWith is the plain Kalman filter", () => {
  const { data } = synthetic();
  const a = computeTrendWith(data, { method: "kalman", mode: "smooth" }).points.map((p) => p.trend);
  const b = computeTrendWith(data, { mode: "smooth" }).points.map((p) => p.trend);
  assert.deepEqual(a, b);
});

test("estimateTrendParams keeps the trend calm through water-weight swings", async () => {
  const { estimateParams, computeTrend } = await import("../core/weightTrend.ts");
  const { estimateTrendParams } = await import("../core/methods.ts");
  let seed = 3;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const data: { time: number; weight: number }[] = [], truth: number[] = [];
  let water = 0;
  for (let d = 0; d < 400; d++) {
    water = 0.7 * water + 0.45 * gauss(); // water weight that lasts a few days
    if (rnd() < 0.15) continue;
    data.push({ time: T0 + d * DAY, weight: 90 + water + 0.2 * gauss() });
    truth.push(90);
  }
  const err = (p: object) => rmse(computeTrend(data, { params: p, mode: "smooth" }).points.map((x) => x.trend), truth);
  const calm = err(estimateTrendParams(data)), ml = err(estimateParams(data));
  assert.ok(calm < ml * 0.75, `trend estimate ${calm.toFixed(2)} vs maximum likelihood ${ml.toFixed(2)}`);
});
