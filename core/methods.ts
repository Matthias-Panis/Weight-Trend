/**
 * Other ways to average your weight, next to the Kalman filter in weightTrend.ts.
 * All of them handle irregular weigh-ins (gaps, several per day), skip outliers the same way,
 * and return the same TrendResult, so the app can switch between them or draw two side by side.
 *
 * Imports are single-line: scripts/build-engine.mjs strips them when it joins the two files.
 */
import { computeTrend, DEFAULT_PARAMS, DAY_MS, prepare } from "./weightTrend.ts";
import type { KalmanParams, Measurement, Obs, TrendOptions, TrendPoint, TrendResult, Forecast } from "./weightTrend.ts";

export type Method = "kalman" | "ema" | "sma" | "median" | "holt" | "loess";

export interface MethodInfo {
  id: Method;
  name: string;
  about: string;
  /** Default window in days (0: not used). */
  defaultDays: number;
  /** Does "live" versus "smoothed in hindsight" make a difference? */
  usesMode: boolean;
}

export const METHODS: MethodInfo[] = [
  { id: "kalman", name: "Kalman filter", defaultDays: 0, usesMode: true,
    about: "Estimates your weight and your pace together, with an honest uncertainty band. Copes best with gaps." },
  { id: "ema", name: "Exponential moving average", defaultDays: 19, usesMode: false,
    about: "The Hacker's Diet method: every weigh-in moves the average part of the way (19 days ≈ 10% per day). Simple and steady, but lags behind when you lose or gain." },
  { id: "sma", name: "Moving average", defaultDays: 7, usesMode: true,
    about: "The plain average of all weigh-ins in the last N days, or centred around each day in hindsight." },
  { id: "median", name: "Moving median", defaultDays: 7, usesMode: true,
    about: "The middle value of the last N days. Single odd weigh-ins have no effect at all." },
  { id: "holt", name: "Double exponential (Holt)", defaultDays: 14, usesMode: false,
    about: "An exponential average that also follows your pace, so it lags much less while you are losing or gaining." },
  { id: "loess", name: "LOESS (local regression)", defaultDays: 21, usesMode: true,
    about: "Fits a straight line through the weigh-ins around each day, nearby days counting more, and ignores outliers. Very smooth in hindsight." },
];

export interface MethodOptions extends TrendOptions {
  method?: Method;
  /** Window in days; the method's default when left out. */
  days?: number;
}

/** Trend and slope (per day) with their standard deviations, at one weigh-in. */
interface Estimate {
  trend: number;
  trendSd: number;
  slope: number;
  slopeSd: number;
}

type Smoother = (obs: Obs[], days: number, live: boolean, sigma: number) => Estimate[];

/** A slope we know nothing about: 1 kg/day either way. */
const UNKNOWN_SLOPE_SD = 1;
/** Slopes are taken over at least two weeks, shorter windows are too noisy for a pace. */
const MIN_SLOPE_DAYS = 14;

export function methodInfo(method: Method): MethodInfo {
  return METHODS.find((m) => m.id === method) ?? METHODS[0];
}

/** Compute the trend with any of the methods. "kalman" (the default) is computeTrend itself. */
export function computeTrendWith(data: Measurement[], options: MethodOptions = {}): TrendResult {
  const method = options.method ?? "kalman";
  if (method === "kalman") return computeTrend(data, options);
  const params: KalmanParams = { ...DEFAULT_PARAMS, ...options.params };
  const obs = prepare(data);
  if (obs.length === 0) return { points: [], params, logLikelihood: NaN };
  const live = options.mode !== "smooth";
  const days = Math.max(1, options.days ?? methodInfo(method).defaultDays);
  const outlier = flagOutliers(obs, params.outlierThreshold);
  const clean = obs.filter((_, i) => !outlier[i]);
  const est = SMOOTHERS[method](clean, days, live, noiseSd(clean));
  const points = obs.map((o, i) => toPoint(o, outlier[i], estimateAt(clean, est, o.time)));
  return { points, params, logLikelihood: NaN };
}

/** Forecast from the last point of any result: the trend continued at the current pace. */
export function forecastFromResult(result: TrendResult, at: number): Forecast | null {
  const last = result.points[result.points.length - 1];
  if (!last) return null;
  const dt = Math.max(0, (at - last.time) / DAY_MS);
  const slope = last.slopePerWeek / 7, slopeSd = last.slopeSdPerWeek / 7;
  return { time: at, trend: last.trend + slope * dt, trendSd: Math.sqrt(last.trendSd ** 2 + (slopeSd * dt) ** 2) };
}

// ---------- Small statistics helpers ----------

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b), n = s.length;
  if (n === 0) return NaN;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Robust standard deviation: 1.4826 × the median absolute deviation. */
const robustSd = (residuals: number[]) => 1.4826 * median(residuals.map(Math.abs));

/** Indices of the weigh-ins in [from, to] (inclusive), for obs sorted by time. */
function windowRange(obs: Obs[], from: number, to: number): [number, number] {
  let lo = 0, hi = obs.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (obs[m].time < from) lo = m + 1; else hi = m; }
  let end = lo;
  while (end < obs.length && obs[end].time <= to) end++;
  return [lo, end];
}

/** The time window around obs[i]: the last `days` (live) or `days` centred on it (hindsight). */
function windowAround(obs: Obs[], i: number, days: number, live: boolean): [number, number] {
  const t = obs[i].time, span = days * DAY_MS;
  return live ? windowRange(obs, t - span, t) : windowRange(obs, t - span / 2, t + span / 2);
}

// ---------- Outliers and noise ----------

/**
 * A weigh-in is an outlier when it is further than `threshold` robust sd's from the median
 * of the week before it. A lasting change soon moves that median, so it is accepted again.
 */
function flagOutliers(obs: Obs[], threshold: number): boolean[] {
  const residual: (number | null)[] = obs.map((o, i) => {
    const [a] = windowRange(obs, o.time - 7 * DAY_MS, o.time);
    const before = obs.slice(a, i).map((x) => x.weight);
    return before.length >= 3 ? o.weight - median(before) : null;
  });
  const known = residual.filter((r): r is number => r !== null);
  const sigma = Math.max(known.length ? robustSd(known) : 0, 0.1);
  return residual.map((r) => r !== null && Math.abs(r) > threshold * sigma);
}

/** Day-to-day scale noise: robust sd of the distance to the median of the surrounding week. */
function noiseSd(obs: Obs[]): number {
  const residuals = obs.map((o, i) => {
    const [a, b] = windowAround(obs, i, 7, false);
    return o.weight - median(obs.slice(a, b).map((x) => x.weight));
  });
  return Math.max(robustSd(residuals) || 0, 0.05);
}

/**
 * Kalman settings for a calm trend weight. The scale noise is how far your weigh-ins wander from
 * the median of the surrounding two weeks: that counts day-to-day scale noise and water weight
 * that comes and goes within days. The other settings stay at their defaults.
 *
 * Unlike estimateParams (maximum likelihood), this does not try to predict tomorrow's weigh-in.
 * On real data with water-weight swings, maximum likelihood follows every swing.
 */
export function estimateTrendParams(data: Measurement[], base: Partial<KalmanParams> = {}): KalmanParams {
  const start: KalmanParams = { ...DEFAULT_PARAMS, ...base };
  const obs = prepare(data);
  if (obs.length < 30) return start;
  const outlier = flagOutliers(obs, Math.max(start.outlierThreshold, 4));
  const clean = obs.filter((_, i) => !outlier[i]);
  const residuals = clean.map((o, i) => {
    const [a, b] = windowAround(clean, i, 15, false);
    return o.weight - median(clean.slice(a, b).map((x) => x.weight));
  });
  return { ...start, measurementSd: Math.min(1.5, Math.max(0.2, robustSd(residuals))) };
}

// ---------- Slope (pace) ----------

/** Ordinary least squares of weight against time (days) on obs[a..b), with standard errors. */
function lineFit(obs: Obs[], a: number, b: number, sigma: number): { slope: number; slopeSd: number } {
  const n = b - a;
  if (n < 3) return { slope: 0, slopeSd: UNKNOWN_SLOPE_SD };
  const xs = obs.slice(a, b).map((o) => o.time / DAY_MS), ys = obs.slice(a, b).map((o) => o.weight);
  const mx = mean(xs), my = mean(ys);
  let sxx = 0, sxy = 0;
  for (let k = 0; k < n; k++) { sxx += (xs[k] - mx) ** 2; sxy += (xs[k] - mx) * (ys[k] - my); }
  if (sxx < 3) return { slope: 0, slopeSd: UNKNOWN_SLOPE_SD }; // all within a day or two
  const slope = sxy / sxx;
  let ssr = 0;
  for (let k = 0; k < n; k++) ssr += (ys[k] - my - slope * (xs[k] - mx)) ** 2;
  const s = Math.max(Math.sqrt(ssr / (n - 2)), sigma * 0.5);
  return { slope, slopeSd: s / Math.sqrt(sxx) };
}

/** The pace at obs[i], from a straight line through the weigh-ins around it. */
function paceAt(obs: Obs[], i: number, days: number, live: boolean, sigma: number) {
  const [a, b] = windowAround(obs, i, Math.max(days, MIN_SLOPE_DAYS), live);
  return lineFit(obs, a, b, sigma);
}

// ---------- The methods ----------

/** Per-step weight of a new weigh-in after dt days, for a smoothing factor α per day. */
const stepWeight = (alpha: number, dt: number) => 1 - Math.pow(1 - alpha, Math.max(dt, 0.5));

/** Exponential moving average, time-aware. α = 2 / (days + 1); 19 days gives the Hacker's Diet 10%. */
function ema(obs: Obs[], days: number, _live: boolean, sigma: number): Estimate[] {
  const alpha = 2 / (days + 1), sd = sigma * Math.sqrt(alpha / (2 - alpha));
  let e = obs[0].weight;
  return obs.map((o, i) => {
    if (i > 0) e += stepWeight(alpha, (o.time - obs[i - 1].time) / DAY_MS) * (o.weight - e);
    return { trend: e, trendSd: sd, ...paceAt(obs, i, days, true, sigma) };
  });
}

/** Moving average over a time window (not a fixed number of weigh-ins, so gaps are fine). */
function sma(obs: Obs[], days: number, live: boolean, sigma: number): Estimate[] {
  return obs.map((_, i) => {
    const [a, b] = windowAround(obs, i, days, live);
    const ws = obs.slice(a, b).map((o) => o.weight);
    return { trend: mean(ws), trendSd: sigma / Math.sqrt(ws.length), ...paceAt(obs, i, days, live, sigma) };
  });
}

/** Moving median over a time window. A median is about 25% noisier than a mean (√(π/2)). */
function movingMedian(obs: Obs[], days: number, live: boolean, sigma: number): Estimate[] {
  return obs.map((_, i) => {
    const [a, b] = windowAround(obs, i, days, live);
    const ws = obs.slice(a, b).map((o) => o.weight);
    return { trend: median(ws), trendSd: 1.2533 * sigma / Math.sqrt(ws.length), ...paceAt(obs, i, days, live, sigma) };
  });
}

/** Holt's double exponential smoothing (level and pace), time-aware. Pace smoothing is a third of α. */
function holt(obs: Obs[], days: number, _live: boolean, sigma: number): Estimate[] {
  const alpha = 2 / (days + 1), beta = alpha / 3, sd = 1.2 * sigma * Math.sqrt(alpha / (2 - alpha));
  let level = obs[0].weight, pace = 0;
  return obs.map((o, i) => {
    if (i > 0) {
      const dt = (o.time - obs[i - 1].time) / DAY_MS;
      const a = stepWeight(alpha, dt), b = stepWeight(beta, dt);
      const next = a * o.weight + (1 - a) * (level + pace * dt);
      if (dt > 0.01) pace = b * (next - level) / dt + (1 - b) * pace;
      level = next;
    }
    return { trend: level, trendSd: sd, slope: pace, slopeSd: paceAt(obs, i, days, true, sigma).slopeSd };
  });
}

const tricube = (u: number) => (u >= 1 ? 0 : (1 - u ** 3) ** 3);
const bisquare = (u: number) => (u >= 1 ? 0 : (1 - u ** 2) ** 2);

/** Weighted straight line through obs[a..b) around time t: value and slope at t, with sd's. */
function localLine(obs: Obs[], a: number, b: number, t: number, w: number[], sigma: number): Estimate {
  let sw = 0, sx = 0, sy = 0;
  for (let k = a; k < b; k++) { const x = (obs[k].time - t) / DAY_MS; sw += w[k - a]; sx += w[k - a] * x; sy += w[k - a] * obs[k].weight; }
  if (sw <= 0) return { trend: NaN, trendSd: NaN, slope: 0, slopeSd: UNKNOWN_SLOPE_SD };
  const mx = sx / sw, my = sy / sw;
  let sxx = 0, sxy = 0, sw2 = 0, sw2xx = 0;
  for (let k = a; k < b; k++) {
    const x = (obs[k].time - t) / DAY_MS - mx, wk = w[k - a];
    sxx += wk * x * x; sxy += wk * x * (obs[k].weight - my); sw2 += wk * wk; sw2xx += wk * wk * x * x;
  }
  const slope = sxx > 1e-9 ? sxy / sxx : 0;
  const trend = my - slope * mx; // the line's value at t (x = 0)
  const slopeSd = sxx > 1e-9 ? sigma * Math.sqrt(sw2xx) / sxx : UNKNOWN_SLOPE_SD;
  const trendSd = Math.sqrt((sigma * Math.sqrt(sw2) / sw) ** 2 + (mx * slopeSd) ** 2);
  return { trend, trendSd, slope, slopeSd: Math.min(slopeSd, UNKNOWN_SLOPE_SD) };
}

/**
 * LOESS: a tricube-weighted straight line through the weigh-ins around each day, refitted twice
 * with bisquare weights that push down weigh-ins far from the line (Cleveland's robust LOESS).
 */
function loess(obs: Obs[], days: number, live: boolean, sigma: number): Estimate[] {
  let robust = obs.map(() => 1);
  let est: Estimate[] = [];
  for (let pass = 0; pass < 3; pass++) {
    est = obs.map((o, i) => {
      const [a, b] = windowAround(obs, i, days, live);
      const reach = (live ? days : days / 2) * DAY_MS + 1;
      const w = obs.slice(a, b).map((x, k) => tricube(Math.abs(x.time - o.time) / reach) * robust[a + k]);
      return localLine(obs, a, b, o.time, w, sigma);
    });
    const res = obs.map((o, i) => o.weight - est[i].trend);
    const s = median(res.map(Math.abs)) || sigma;
    robust = res.map((r) => bisquare(Math.abs(r) / (6 * s)));
  }
  return est;
}

const SMOOTHERS: Record<Exclude<Method, "kalman">, Smoother> = { ema, sma, median: movingMedian, holt, loess };

// ---------- Back to points ----------

/** The estimate at time t: from the last clean weigh-in at or before t, carried on at its pace. */
function estimateAt(clean: Obs[], est: Estimate[], t: number): Estimate {
  let lo = 0, hi = clean.length - 1, k = 0;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (clean[m].time <= t) { k = m; lo = m + 1; } else hi = m - 1; }
  const e = est[k], dt = (t - clean[k].time) / DAY_MS;
  return dt === 0 ? e : { ...e, trend: e.trend + e.slope * dt };
}

function toPoint(o: Obs, outlier: boolean, e: Estimate): TrendPoint {
  return {
    time: o.time,
    weight: o.weight,
    trend: e.trend,
    trendSd: e.trendSd,
    slopePerWeek: e.slope * 7,
    slopeSdPerWeek: e.slopeSd * 7,
    outlier,
  };
}
