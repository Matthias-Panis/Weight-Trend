# Weight trend

Turns noisy bathroom-scale readings into a trend weight you can trust, with a pace in kg per week
and an honest uncertainty band. Comes with a small Android app that reads (and writes) your weight
through Health Connect, so weigh-ins from your smart scale, Fitbit, Google Fit or Samsung Health
show up automatically.

## How it works

The trend is a Kalman filter with a *local linear trend* model. The state is `[weight, pace]`.

- **Irregular data is fine.** Between two weigh-ins `Δt` days apart the weight moves by `pace × Δt`
  and the uncertainty grows, so after a gap the next weigh-in counts for more.
- **Outliers are ignored.** A reading more than 4 sd away from the prediction does not count,
  unless it happens three times in a row (then it is a real change).
- **Uncertainty band.** Every point has a standard deviation for both the weight and the pace.
- **Self-tuning.** From 30 weigh-ins, `estimateParams` picks the noise settings that best explain
  your own data (maximum likelihood over a grid).
- **Live or hindsight.** `mode: "filter"` uses only past data, as you would see it on the day;
  `mode: "smooth"` (Rauch-Tung-Striebel) also uses later data for a cleaner history.

On 200 days of synthetic data with 30% missed days, a two-week gap and outliers, the error against
the true weight was 0.26 kg for the filter and 0.15 kg for the smoother, against 0.46 kg for an
EMA (α = 0.1) and 0.65 kg for the raw readings.

## Layout

| Path | What |
| --- | --- |
| `core/weightTrend.ts` | The trend engine. No dependencies, plain TypeScript that Node can run directly. |
| `core/methods.ts` | Other averages next to the Kalman filter: exponential moving average (Hacker's Diet), moving average, moving median, Holt double exponential and robust LOESS, plus `estimateTrendParams`. |
| `test/` | Tests (`npm test`). |
| `android/` | The Android app: a WebView UI (`assets/index.html`) plus a Java bridge for storage and Health Connect. |
| `demo/` | An interactive web demo: paste your own data, tune the settings, compare with an EMA. |
| `scripts/build-engine.mjs` | Strips the types from the core so the app and the demo can load it. |

## Using the engine

```ts
import { computeTrend, estimateParams, forecast, daysToGoal } from "./core/weightTrend.ts";

const data = [{ time: "2026-12-01T07:10", weight: 84.6 }, /* ... */];
const params = estimateParams(data);            // or leave out for the defaults
const res = computeTrend(data, { params, mode: "smooth" });
const now = res.points.at(-1);                  // { trend, trendSd, slopePerWeek, slopeSdPerWeek, outlier, ... }
forecast(data, Date.now() + 28 * 86_400_000, { params });  // { trend, trendSd }
daysToGoal(res, 78);                            // days, or null if not heading there
```

## Other averaging methods

`computeTrendWith(data, { method, days, mode })` from `core/methods.ts` gives the same result shape
for `"kalman"`, `"ema"`, `"sma"`, `"median"`, `"holt"` and `"loess"`. All of them work on irregular
weigh-ins and skip outliers (more than a few robust sd's from the median of the week before).

The app estimates the Kalman settings with `estimateTrendParams`: the scale noise is how far weigh-ins
wander from the median of the surrounding two weeks. Maximum likelihood (`estimateParams`) is better
at predicting tomorrow's weigh-in, but on real data with water weight that comes and goes over a few
days it follows every swing.

## The Android app

- Enter weigh-ins, see your trend weight ± band, pace per week, a 4-week forecast or the date you
  reach your goal, and a chart (30 days to all time). Undo for every change, CSV import and export. Earlier goals are kept with their dates (you can add older ones), and the goal line in the chart follows them.
- **Health Connect** (Android 14 and later): tap *Connect*, allow access, and all your weight records
  come in. The app syncs again whenever you open it, and weigh-ins you enter are saved to Health
  Connect too. On Android 13 and older the app works with local data only.
- **Body fat** (optional, off until you say yes): the app asks once, and *Settings → Health Connect* has the
  switch. Shows a 7-day average on the home page, the measurement with each weigh-in, and a body fat chart (a trend where there are 10 in 30 days, dots elsewhere).
- Follows the system light or dark theme. Settings › Colors: *Colorful* (a color per tile, with the
  phone's own Material You color as the main one) or *Android* (Material You only). The main color can be any of 12 shades of the phone's palette.
- **Better Health**: the trend weight, pace and averaging method are shared with the Better Health
  app for its Home tile, through a content provider that only answers Better Health signed with its
  own key. Tapping the tile there opens this app.

### Building the APK

The build uses the Android command-line tools directly, without Gradle.

On Windows with an Android SDK (build-tools and platform 34 or newer) and a JDK, `npm run apk`
builds and signs with the key in `~/keys/weight-trend/` (or `KEYSTORE` and `KEYSTORE_PASS_FILE`);
`npm run apk:install` also installs it with adb.

On Debian or Ubuntu:

```sh
sudo apt-get install android-sdk-platform-23 android-sdk-build-tools apksigner zipalign dalvik-exchange
# compile-only framework jar with the Android 14+ Health Connect APIs (Maven Central):
curl -LO https://repo1.maven.org/maven2/org/robolectric/android-all/15-robolectric-14663667-2/android-all-15-robolectric-14663667-2.jar
ANDROID_ALL_JAR=$PWD/android-all-15-robolectric-14663667-2.jar KEYSTORE_PASS=... bash android/build.sh
```

The signed APK lands in `android/build/`. Keep using the same keystore (not in this repo), or
Android will refuse to install an update over the existing app. Bump `versionCode` and
`versionName` in `android/AndroidManifest.xml` for each release.

## Demo

```sh
npm run engine && open demo/index.html
```
