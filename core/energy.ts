// A plan's weight over time when the energy you burn falls as you get lighter.
//
// Eating a fixed amount below (or above) what you burn today does not keep the same deficit:
// a lighter body burns less, so the deficit shrinks with every kilo lost and the weight levels
// off. A common rule of thumb (Hall et al., 2011) is that energy needs change by about
// 22 kcal per day for each kilo of body weight. With the energy in a kilo of body weight
// (about 7,700 kcal) that gives a weight that moves towards a plateau along an exponential:
//
//   w(t) = w0 + (kcal / BURN_PER_KG) * (1 - exp(-BURN_PER_KG * t / ENERGY_PER_KG))
//
// with kcal the planned deficit (−) or surplus (+) per day at the start, t in days.

export const ENERGY_PER_KG = 7700; // kcal in a kilo of body weight, mostly fat
export const BURN_PER_KG = 22; // kcal per day less burned for each kilo lighter

/** The weight where the plan levels off: there the deficit has shrunk to nothing. */
export function planPlateau(w0: number, kcal: number): number {
  return w0 + kcal / BURN_PER_KG;
}

/** Weight after `days` on a plan that starts at `kcal` per day below (−) or above (+) what you burn. */
export function planWeight(w0: number, kcal: number, days: number): number {
  return w0 + (kcal / BURN_PER_KG) * (1 - Math.exp(-BURN_PER_KG * days / ENERGY_PER_KG));
}

/** Days until the plan reaches `goal`, or null when it levels off before it (or moves away). */
export function planDaysTo(w0: number, kcal: number, goal: number): number | null {
  const gap = goal - w0;
  if (gap === 0) return 0;
  if (!kcal || Math.sign(gap) !== Math.sign(kcal)) return null;
  const share = gap * BURN_PER_KG / kcal; // part of the way to the plateau
  if (share >= 1) return null;
  return -(ENERGY_PER_KG / BURN_PER_KG) * Math.log(1 - share);
}
