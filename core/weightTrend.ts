/**
 * Weight trend with a Kalman filter ("local linear trend" model).
 *
 * State x = [level (kg), slope (kg/day)].
 * Between two measurements dt days apart:
 *   level' = level + slope * dt + noise
 *   slope' = slope + noise
 * Measurement: weight = level + measurement noise (sigma ≈ 0.5–0.8 kg).
 *
 * Handles irregular measurements (gaps, several per day), rejects outliers,
 * reports an uncertainty band, and can estimate its noise parameters from
 * your own data (maximum likelihood over a grid).
 *
 * No dependencies. Only "erasable" TypeScript, so it also runs with
 * `node --experimental-strip-types`.
 */

export interface Measurement {
  /** Time of the measurement (Date, ISO string or ms since epoch). */
  time: Date | string | number;
  /** Weight in kg. */
  weight: number;
}

export interface KalmanParams {
  /** Standard deviation of day-to-day scale noise (kg). */
  measurementSd: number;
  /** How fast the true weight can move independently of the slope (kg per √day). */
  levelSd: number;
  /** How fast the slope can change (kg/day per √day). */
  slopeSd: number;
  /** Measurements further than this many standard deviations from the prediction are ignored. */
  outlierThreshold: number;
}

export const DEFAULT_PARAMS: KalmanParams = {
  measurementSd: 0.6,
  levelSd: 0.05,
  slopeSd: 0.004,
  outlierThreshold: 4,
};

export interface TrendPoint {
  time: number; // ms since epoch
  weight: number; // raw measurement
  trend: number; // estimated true weight (kg)
  trendSd: number; // uncertainty of that weight (kg, 1 sd)
  slopePerWeek: number; // slope (kg/week)
  slopeSdPerWeek: number; // uncertainty of the slope (kg/week, 1 sd)
  outlier: boolean; // measurement rejected as an outlier
}

export interface TrendResult {
  points: TrendPoint[];
  params: KalmanParams;
  /** Log-likelihood of the data under these parameters (higher = better fit). */
  logLikelihood: number;
}

type Vec = [number, number];
type Mat = [number, number, number, number]; // [a, b, c, d] = [[a, b], [c, d]]
export type Obs = { time: number; weight: number };
type State = { x: Vec; P: Mat };

export const DAY_MS = 86_400_000;

// ---------- Input ----------

function toMs(t: Date | string | number): number {
  if (typeof t === "number") return t;
  if (t instanceof Date) return t.getTime();
  const ms = Date.parse(t);
  if (Number.isNaN(ms)) throw new Error(`Invalid date: ${t}`);
  return ms;
}

/** Times in ms, invalid weights dropped, sorted by time. */
export function prepare(data: Measurement[]): Obs[] {
  return data
    .map((m) => ({ time: toMs(m.time), weight: m.weight }))
    .filter((m) => Number.isFinite(m.weight) && m.weight > 0)
    .sort((a, b) => a.time - b.time);
}

function resolveParams(options: TrendOptions): KalmanParams {
  return { ...DEFAULT_PARAMS, ...options.params };
}

// ---------- 2×2 matrix helpers ----------

/** A · B */
function matMul(A: Mat, B: Mat): Mat {
  return [
    A[0] * B[0] + A[1] * B[2],
    A[0] * B[1] + A[1] * B[3],
    A[2] * B[0] + A[3] * B[2],
    A[2] * B[1] + A[3] * B[3],
  ];
}

/** base + A · Bᵀ (summed left to right) */
function addMulTransposed(base: Mat, A: Mat, B: Mat): Mat {
  return [
    base[0] + A[0] * B[0] + A[1] * B[1],
    base[1] + A[0] * B[2] + A[1] * B[3],
    base[2] + A[2] * B[0] + A[3] * B[1],
    base[3] + A[2] * B[2] + A[3] * B[3],
  ];
}

/** base + M · v (summed left to right) */
function addMatVec(base: Vec, M: Mat, v: Vec): Vec {
  return [base[0] + M[0] * v[0] + M[1] * v[1], base[1] + M[2] * v[0] + M[3] * v[1]];
}

function matSub(A: Mat, B: Mat): Mat {
  return [A[0] - B[0], A[1] - B[1], A[2] - B[2], A[3] - B[3]];
}

/** Inverse, or null when (nearly) singular. */
function inverse(M: Mat): Mat | null {
  const [a, b, c, d] = M;
  const det = a * d - b * c;
  if (!(Math.abs(det) > 1e-18)) return null;
  return [d / det, -b / det, -c / det, a / det];
}

// ---------- Kalman filter ----------

/** Transition matrix and process noise for a step of dt days. */
function transition(dt: number, p: KalmanParams): { F: Mat; Q: Mat } {
  const qs = p.slopeSd * p.slopeSd;
  const ql = p.levelSd * p.levelSd;
  // Integrated random walk on the slope + random walk on the level.
  const Q: Mat = [
    qs * dt * dt * dt / 3 + ql * dt,
    qs * dt * dt / 2,
    qs * dt * dt / 2,
    qs * dt,
  ];
  return { F: [1, dt, 0, 1], Q };
}

function predict(x: Vec, P: Mat, F: Mat, Q: Mat): State {
  const dt = F[1];
  const xp: Vec = [x[0] + dt * x[1], x[1]];
  // P' = F P Fᵀ + Q, written out for F = [[1, dt], [0, 1]]
  const [a, b, c, d] = P;
  const Pp: Mat = [
    a + dt * (b + c) + dt * dt * d + Q[0],
    b + dt * d + Q[1],
    c + dt * d + Q[2],
    d + Q[3],
  ];
  return { x: xp, P: Pp };
}

/** Start: level = first measurement, slope unknown (sd 0.1 kg/day ≈ 0.7 kg/week). */
function initialState(first: Obs, R: number): State {
  return { x: [first.weight, 0], P: [R, 0, 0, 0.1 * 0.1] };
}

/** Measurement update: P = (I - K H) P'. Joseph form is not needed here. */
function correct(pred: State, innovation: number, S: number): State {
  const K: Vec = [pred.P[0] / S, pred.P[2] / S];
  const x: Vec = [pred.x[0] + K[0] * innovation, pred.x[1] + K[1] * innovation];
  const [a, b, c, d] = pred.P;
  const P: Mat = [a - K[0] * a, b - K[0] * b, c - K[1] * a, d - K[1] * b];
  // Keep symmetric against rounding errors.
  const off = (P[1] + P[2]) / 2;
  P[1] = off;
  P[2] = off;
  return { x, P };
}

/**
 * Never treat the first measurement as an outlier; it sets the starting point.
 * After 3 outliers in a row it is probably a real jump: accept again.
 */
function isOutlier(i: number, z: number, threshold: number, rejectedInARow: number): boolean {
  return i > 0 && Math.abs(z) > threshold && rejectedInARow < 3;
}

function logLikelihoodTerm(S: number, z: number): number {
  return -0.5 * (Math.log(2 * Math.PI * S) + z * z);
}

interface FilterStep {
  time: number;
  weight: number;
  xPred: Vec;
  PPred: Mat;
  x: Vec;
  P: Mat;
  F: Mat;
  outlier: boolean;
}

function runFilter(obs: Obs[], p: KalmanParams): { steps: FilterStep[]; logLikelihood: number } {
  const steps: FilterStep[] = [];
  if (obs.length === 0) return { steps, logLikelihood: 0 };

  const R = p.measurementSd * p.measurementSd;
  let state = initialState(obs[0], R);
  let prevTime = obs[0].time;
  let logLik = 0;
  let rejectedInARow = 0;

  for (let i = 0; i < obs.length; i++) {
    const { time, weight } = obs[i];
    const dt = i === 0 ? 0 : (time - prevTime) / DAY_MS;
    const { F, Q } = transition(dt, p);
    const pred = i === 0 ? state : predict(state.x, state.P, F, Q);

    const innovation = weight - pred.x[0];
    const S = pred.P[0] + R;
    const z = innovation / Math.sqrt(S);
    const outlier = isOutlier(i, z, p.outlierThreshold, rejectedInARow);
    rejectedInARow = outlier ? rejectedInARow + 1 : 0;

    if (outlier) {
      state = pred;
    } else {
      state = correct(pred, innovation, S);
      if (i > 0) logLik += logLikelihoodTerm(S, z);
    }

    steps.push({ time, weight, xPred: pred.x, PPred: pred.P, x: state.x, P: state.P, F, outlier });
    prevTime = time;
  }
  return { steps, logLikelihood: logLik };
}

// ---------- Rauch-Tung-Striebel smoother ----------

/** One backward step: combine the filtered state at k with the smoothed state at k + 1. */
function smoothStep(cur: FilterStep, next: FilterStep, after: State): State {
  const inv = inverse(next.PPred);
  if (!inv) return { x: cur.x, P: cur.P };
  const dt = next.F[1];
  const [a, b, c, d] = cur.P;
  const PF: Mat = [a + dt * b, b, c + dt * d, d]; // P Fᵀ
  const C = matMul(PF, inv); // C = P_k Fᵀ (P'_{k+1})⁻¹
  const dx: Vec = [after.x[0] - next.xPred[0], after.x[1] - next.xPred[1]];
  const x = addMatVec(cur.x, C, dx);
  // P = P_k + C (Ps_{k+1} - P'_{k+1}) Cᵀ
  const CD = matMul(C, matSub(after.P, next.PPred));
  const P = addMulTransposed(cur.P, CD, C);
  return { x, P };
}

/** Also uses later measurements, for a smoother historical line. */
function smooth(steps: FilterStep[]): State[] {
  const n = steps.length;
  const out: State[] = new Array(n);
  if (n === 0) return out;
  out[n - 1] = { x: steps[n - 1].x, P: steps[n - 1].P };
  for (let k = n - 2; k >= 0; k--) out[k] = smoothStep(steps[k], steps[k + 1], out[k + 1]);
  return out;
}

// ---------- Public API ----------

export interface TrendOptions {
  params?: Partial<KalmanParams>;
  /**
   * "filter" (default): each point uses only measurements up to then, as an app would show it live.
   * "smooth": also uses later measurements, for a nicer historical chart.
   * The last point is identical in both modes.
   */
  mode?: "filter" | "smooth";
}

function toTrendPoint(step: FilterStep, state: State): TrendPoint {
  return {
    time: step.time,
    weight: step.weight,
    trend: state.x[0],
    trendSd: Math.sqrt(Math.max(state.P[0], 0)),
    slopePerWeek: state.x[1] * 7,
    slopeSdPerWeek: Math.sqrt(Math.max(state.P[3], 0)) * 7,
    outlier: step.outlier,
  };
}

/** Compute the weight trend for a series of measurements. */
export function computeTrend(data: Measurement[], options: TrendOptions = {}): TrendResult {
  const params = resolveParams(options);
  const { steps, logLikelihood } = runFilter(prepare(data), params);
  const states = options.mode === "smooth" ? smooth(steps) : steps.map((s) => ({ x: s.x, P: s.P }));
  const points = steps.map((s, i) => toTrendPoint(s, states[i]));
  return { points, params, logLikelihood };
}

export interface Forecast {
  time: number;
  trend: number;
  trendSd: number;
}

/** Forecast the weight at a future time, with uncertainty that grows the further ahead it is. */
export function forecast(
  data: Measurement[],
  at: Date | string | number,
  options: TrendOptions = {},
): Forecast | null {
  const params = resolveParams(options);
  const { steps } = runFilter(prepare(data), params);
  if (steps.length === 0) return null;
  const last = steps[steps.length - 1];
  const t = toMs(at);
  const dt = Math.max(0, (t - last.time) / DAY_MS);
  const { F, Q } = transition(dt, params);
  const p = predict(last.x, last.P, F, Q);
  return { time: t, trend: p.x[0], trendSd: Math.sqrt(p.P[0]) };
}

/** Is the slope at least 2 standard deviations away from zero? */
function slopeIsSignificant(point: TrendPoint): boolean {
  return Math.abs(point.slopePerWeek) >= 2 * point.slopeSdPerWeek;
}

/**
 * In how many days will you reach your goal weight at the current slope?
 * Returns null if you are heading the wrong way or the slope is not significant.
 */
export function daysToGoal(result: TrendResult, goalWeight: number): number | null {
  const last = result.points[result.points.length - 1];
  if (!last) return null;
  if (!slopeIsSignificant(last)) return null;
  const perDay = last.slopePerWeek / 7;
  const gap = goalWeight - last.trend;
  if (gap === 0) return 0;
  if (Math.sign(gap) !== Math.sign(perDay)) return null;
  return gap / perDay;
}

// ---------- Parameter estimation ----------

type Candidate = { m: number; l: number; s: number; ll: number };
type Evaluate = (m: number, l: number, s: number) => number;

/** Search bounds: the estimate never leaves these, however the fine grid moves. */
const BOUNDS = { m: [0.2, 1.5], l: [0.005, 0.5], s: [0.0003, 0.03] } as const;

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/** A fine grid of 7 values around v (× / ÷ factor), kept inside the bounds. */
function fineGrid(v: number, factor: number, bounds: readonly [number, number]): number[] {
  return logGrid(clamp(v / factor, bounds), clamp(v * factor, bounds), 7);
}

/** n values from lo to hi, evenly spaced on a log scale. */
function logGrid(lo: number, hi: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => lo * Math.pow(hi / lo, i / (n - 1)));
}

/** A grid of values for one parameter, built from the best candidate so far. */
type GridFor = (best: Candidate) => number[];

/**
 * Try every combination of the three grids and return the best candidate.
 * The inner grids are rebuilt around the best candidate so far, just before they are walked,
 * so the search area can move while the search runs.
 */
function gridSearch(evaluate: Evaluate, ms: GridFor, ls: GridFor, ss: GridFor, best: Candidate): Candidate {
  for (const m of ms(best))
    for (const l of ls(best))
      for (const s of ss(best)) {
        const ll = evaluate(m, l, s);
        if (ll > best.ll) best = { m, l, s, ll };
      }
  return best;
}

/**
 * Estimate the noise parameters from your own data by maximising the log-likelihood
 * over a grid. Needs at least ~30 measurements to be meaningful; below that the
 * defaults are returned.
 */
export function estimateParams(data: Measurement[], base: Partial<KalmanParams> = {}): KalmanParams {
  const start: KalmanParams = { ...DEFAULT_PARAMS, ...base };
  const obs = prepare(data);
  if (obs.length < 30) return start;

  // Don't reject outliers with a strict threshold while estimating,
  // otherwise the likelihood rewards too little noise.
  const evaluate: Evaluate = (m, l, s) =>
    runFilter(obs, { ...start, measurementSd: m, levelSd: l, slopeSd: s, outlierThreshold: 6 }).logLikelihood;

  let best: Candidate = { m: start.measurementSd, l: start.levelSd, s: start.slopeSd, ll: -Infinity };
  // Coarse grid.
  best = gridSearch(
    evaluate,
    () => logGrid(BOUNDS.m[0], BOUNDS.m[1], 12),
    () => logGrid(BOUNDS.l[0], BOUNDS.l[1], 10),
    () => logGrid(BOUNDS.s[0], BOUNDS.s[1], 10),
    best,
  );
  // Finer grid around the best point. Before, these grids could drift outside the search bounds
  // (to a scale noise of ±0.15 kg on duplicated data), which made the trend follow every reading.
  best = gridSearch(
    evaluate,
    (b) => fineGrid(b.m, 1.3, BOUNDS.m),
    (b) => fineGrid(b.l, 1.8, BOUNDS.l),
    (b) => fineGrid(b.s, 1.8, BOUNDS.s),
    best,
  );
  return { ...start, measurementSd: best.m, levelSd: best.l, slopeSd: best.s };
}
