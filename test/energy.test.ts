// Run with: node --test --experimental-strip-types test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { planWeight, planDaysTo, planPlateau, ENERGY_PER_KG } from "../core/energy.ts";

test("starts at the planned pace", () => {
  // −550 kcal a day is about −0.5 kg a week at first
  const firstWeek = planWeight(90, -550, 7) - 90;
  assert.ok(Math.abs(firstWeek - (-550 * 7 / ENERGY_PER_KG)) < 0.01, `${firstWeek}`);
});

test("slows down and levels off", () => {
  const w = (d: number) => planWeight(90, -550, d);
  assert.ok(90 - w(90) > w(90) - w(180), "the second 3 months lose less than the first");
  assert.ok(Math.abs(w(5000) - planPlateau(90, -550)) < 0.01);
  assert.equal(planPlateau(90, -550), 65);
});

test("days to a goal match the weight curve", () => {
  const d = planDaysTo(90, -550, 85)!;
  assert.ok(d > 5 / 0.5 * 7, "later than the straight line says");
  assert.ok(Math.abs(planWeight(90, -550, d) - 85) < 1e-9);
});

test("no date when the goal is past the plateau or the other way", () => {
  assert.equal(planDaysTo(90, -220, 80), null); // levels off at 80, never below
  assert.equal(planDaysTo(90, 300, 85), null);
  assert.equal(planDaysTo(90, 0, 85), null);
  assert.equal(planDaysTo(90, -300, 90), 0);
});

test("works for gaining too", () => {
  const d = planDaysTo(60, 330, 63)!;
  assert.ok(Math.abs(planWeight(60, 330, d) - 63) < 1e-9);
});
