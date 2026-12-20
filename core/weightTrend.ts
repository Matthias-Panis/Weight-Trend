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

const DAY_MS = 86_400_000;

function toMs(t: Date | string | number): number {
  if (typeof t === "number") return t;
  if (t instanceof Date) return t.getTime();
  const ms = Date.parse(t);
  if (Number.isNaN(ms)) throw new Error(`Invalid date: ${t}`);
  return ms;
}

function prepare(data: Measurement[]): { time: number; weight: number }[] {
  return data
    .map((m) => ({ time: toMs(m.time), weight: m.weight }))
    .filter((m) => Number.isFinite(m.weight) && m.weight > 0)
    .sort((a, b) => a.time - b.time);
}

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

function predict(x: Vec, P: Mat, F: Mat, Q: Mat): { x: Vec; P: Mat } {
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

function runFilter(
  obs: { time: number; weight: number }[],
  p: KalmanParams,
): { steps: FilterStep[]; logLikelihood: number } {
  const steps: FilterStep[] = [];
  if (obs.length === 0) return { steps, logLikelihood: 0 };

  const R = p.measurementSd * p.measurementSd;
  // Start: level = first measurement, slope unknown (sd 0.1 kg/day ≈ 0.7 kg/week).
  let x: Vec = [obs[0].weight, 0];
  let P: Mat = [R, 0, 0, 0.1 * 0.1];
  let prevTime = obs[0].time;
  let logLik = 0;
  let rejectedInARow = 0;

  for (let i = 0; i < obs.length; i++) {
    const { time, weight } = obs[i];
    const dt = i === 0 ? 0 : (time - prevTime) / DAY_MS;
    const { F, Q } = transition(dt, p);
    const pred = i === 0 ? { x, P } : predict(x, P, F, Q);

    const innovation = weight - pred.x[0];
    const S = pred.P[0] + R;
    const z = innovation / Math.sqrt(S);
    // Never treat the first measurement as an outlier; it sets the starting point.
    // After 3 outliers in a row it is probably a real jump: accept again.
    const outlier = i > 0 && Math.abs(z) > p.outlierThreshold && rejectedInARow < 3;
    rejectedInARow = outlier ? rejectedInARow + 1 : 0;

    if (outlier) {
      x = pred.x;
      P = pred.P;
    } else {
      const K: Vec = [pred.P[0] / S, pred.P[2] / S];
      x = [pred.x[0] + K[0] * innovation, pred.x[1] + K[1] * innovation];
      // Joseph form is not needed here; P = (I - K H) P'
      const [a, b, c, d] = pred.P;
      P = [a - K[0] * a, b - K[0] * b, c - K[1] * a, d - K[1] * b];
      // Keep symmetric against rounding errors.
      const off = (P[1] + P[2]) / 2;
      P[1] = off;
      P[2] = off;
      if (i > 0) logLik += -0.5 * (Math.log(2 * Math.PI * S) + z * z);
    }

    steps.push({ time, weight, xPred: pred.x, PPred: pred.P, x, P, F, outlier });
    prevTime = time;
  }
  return { steps, logLikelihood: logLik };
}

/** Rauch-Tung-Striebel smoother: also uses later measurements, for a smoother historical line. */
function smooth(steps: FilterStep[]): { x: Vec; P: Mat }[] {
  const n = steps.length;
  const out: { x: Vec; P: Mat }[] = new Array(n);
  if (n === 0) return out;
  out[n - 1] = { x: steps[n - 1].x, P: steps[n - 1].P };
  for (let k = n - 2; k >= 0; k--) {
    const cur = steps[k];
    const next = steps[k + 1];
    const dt = next.F[1];
    // C = P_k Fᵀ (P'_{k+1})⁻¹
    const [a, b, c, d] = cur.P;
    const PF: Mat = [a + dt * b, b, c + dt * d, d]; // P Fᵀ
    const [pa, pb, pc, pd] = next.PPred;
    const det = pa * pd - pb * pc;
    if (!(Math.abs(det) > 1e-18)) {
      out[k] = { x: cur.x, P: cur.P };
      continue;
    }
    const inv: Mat = [pd / det, -pb / det, -pc / det, pa / det];
    const C: Mat = [
      PF[0] * inv[0] + PF[1] * inv[2],
      PF[0] * inv[1] + PF[1] * inv[3],
      PF[2] * inv[0] + PF[3] * inv[2],
      PF[2] * inv[1] + PF[3] * inv[3],
    ];
    const s = out[k + 1];
    const dx: Vec = [s.x[0] - next.xPred[0], s.x[1] - next.xPred[1]];
    const x: Vec = [
      cur.x[0] + C[0] * dx[0] + C[1] * dx[1],
      cur.x[1] + C[2] * dx[0] + C[3] * dx[1],
    ];
    // P = P_k + C (Ps_{k+1} - P'_{k+1}) Cᵀ
    const D: Mat = [s.P[0] - pa, s.P[1] - pb, s.P[2] - pc, s.P[3] - pd];
    const CD: Mat = [
      C[0] * D[0] + C[1] * D[2],
      C[0] * D[1] + C[1] * D[3],
      C[2] * D[0] + C[3] * D[2],
      C[2] * D[1] + C[3] * D[3],
    ];
    const P: Mat = [
      a + CD[0] * C[0] + CD[1] * C[1],
      b + CD[0] * C[2] + CD[1] * C[3],
      c + CD[2] * C[0] + CD[3] * C[1],
      d + CD[2] * C[2] + CD[3] * C[3],
    ];
    out[k] = { x, P };
  }
  return out;
}

export interface TrendOptions {
  params?: Partial<KalmanParams>;
  /**
   * "filter" (default): each point uses only measurements up to then, as an app would show it live.
   * "smooth": also uses later measurements, for a nicer historical chart.
   * The last point is identical in both modes.
   */
  mode?: "filter" | "smooth";
}

/** Compute the weight trend for a series of measurements. */
export function computeTrend(data: Measurement[], options: TrendOptions = {}): TrendResult {
  const params: KalmanParams = { ...DEFAULT_PARAMS, ...options.params };
  const obs = prepare(data);
  const { steps, logLikelihood } = runFilter(obs, params);
  const states = options.mode === "smooth" ? smooth(steps) : steps.map((s) => ({ x: s.x, P: s.P }));

  const points: TrendPoint[] = steps.map((s, i) => ({
    time: s.time,
    weight: s.weight,
    trend: states[i].x[0],
    trendSd: Math.sqrt(Math.max(states[i].P[0], 0)),
    slopePerWeek: states[i].x[1] * 7,
    slopeSdPerWeek: Math.sqrt(Math.max(states[i].P[3], 0)) * 7,
    outlier: s.outlier,
  }));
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
  const params: KalmanParams = { ...DEFAULT_PARAMS, ...options.params };
  const obs = prepare(data);
  const { steps } = runFilter(obs, params);
  if (steps.length === 0) return null;
  const last = steps[steps.length - 1];
  const t = toMs(at);
  const dt = Math.max(0, (t - last.time) / DAY_MS);
  const { F, Q } = transition(dt, params);
  const p = predict(last.x, last.P, F, Q);
  return { time: t, trend: p.x[0], trendSd: Math.sqrt(p.P[0]) };
}

/**
 * In how many days will you reach your goal weight at the current slope?
 * Returns null if you are heading the wrong way or the slope is not significant.
 */
export function daysToGoal(result: TrendResult, goalWeight: number): number | null {
  const last = result.points[result.points.length - 1];
  if (!last) return null;
  const perDay = last.slopePerWeek / 7;
  const gap = goalWeight - last.trend;
  if (Math.abs(last.slopePerWeek) < 2 * last.slopeSdPerWeek) return null; // not significant
  if (gap === 0) return 0;
  if (Math.sign(gap) !== Math.sign(perDay)) return null;
  return gap / perDay;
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

  const grid = (lo: number, hi: number, n: number) =>
    Array.from({ length: n }, (_, i) => lo * Math.pow(hi / lo, i / (n - 1)));
  // Don't reject outliers with a strict threshold while estimating,
  // otherwise the likelihood rewards too little noise.
  const evalLL = (m: number, l: number, s: number) =>
    runFilter(obs, { ...start, measurementSd: m, levelSd: l, slopeSd: s, outlierThreshold: 6 })
      .logLikelihood;

  let best = { m: start.measurementSd, l: start.levelSd, s: start.slopeSd, ll: -Infinity };
  // Coarse grid.
  for (const m of grid(0.2, 1.5, 12))
    for (const l of grid(0.005, 0.5, 10))
      for (const s of grid(0.0003, 0.03, 10)) {
        const ll = evalLL(m, l, s);
        if (ll > best.ll) best = { m, l, s, ll };
      }
  // Finer grid around the best point.
  for (const m of grid(best.m / 1.3, best.m * 1.3, 7))
    for (const l of grid(best.l / 1.8, best.l * 1.8, 7))
      for (const s of grid(best.s / 1.8, best.s * 1.8, 7)) {
        const ll = evalLL(m, l, s);
        if (ll > best.ll) best = { m, l, s, ll };
      }
  return { ...start, measurementSd: best.m, levelSd: best.l, slopeSd: best.s };
}
