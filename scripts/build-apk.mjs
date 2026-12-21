// Builds and signs the Weight trend APK with the Android SDK command-line tools, without Gradle.
// Works on Windows, macOS and Linux (android/build.sh does the same on Ubuntu with apt packages).
// Needs Node 22.13+, a JDK (javac, java on PATH) and an Android SDK with build-tools and a platform
// of API 34 or newer.
//
//   node scripts/build-apk.mjs            build android/build/weight-trend-<version>.apk
//   node scripts/build-apk.mjs --install  build, then install on the connected phone (adb)
//
// SDK: ANDROID_HOME / ANDROID_SDK_ROOT, else ~/tools/android-sdk, ~/Android/Sdk or the default
// Android Studio location. Signing: KEYSTORE (default ~/keys/weight-trend/weight-trend.jks) with
// its password in KEYSTORE_PASS_FILE (default keystore-password.txt next to it). Never made here:
// an update only installs when it is signed with the same key as the app on the phone.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const android = join(root, "android");
const build = join(android, "build");
const exe = (name) => (process.platform === "win32" ? name + ".exe" : name);

function findSdk() {
  const candidates = [
    process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    join(homedir(), "tools", "android-sdk"), join(homedir(), "Android", "Sdk"),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android", "Sdk"),
    join(homedir(), "Library", "Android", "sdk"),
  ].filter(Boolean);
  for (const c of candidates) if (existsSync(join(c, "build-tools")) && existsSync(join(c, "platforms"))) return c;
  throw new Error("No Android SDK found. Set ANDROID_HOME.");
}

const newest = (dir, filter = () => true) => {
  const vs = readdirSync(dir).filter(filter).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!vs.length) throw new Error(`Nothing in ${dir}`);
  return join(dir, vs[vs.length - 1]);
};

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: "inherit", ...opts });

function walk(dir, ext, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, ext, out);
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

const sdk = findSdk();
const tools = newest(join(sdk, "build-tools"));
const androidJar = join(newest(join(sdk, "platforms"), (v) => Number(v.replace(/\D/g, "")) >= 34), "android.jar");
const keystore = process.env.KEYSTORE || join(homedir(), "keys", "weight-trend", "weight-trend.jks");
const passFile = process.env.KEYSTORE_PASS_FILE || join(dirname(keystore), "keystore-password.txt");
if (!existsSync(keystore) || !existsSync(passFile)) throw new Error(`Keystore or its password file not found: ${keystore}`);

const version = /android:versionName="([^"]+)"/.exec(readFileSync(join(android, "AndroidManifest.xml"), "utf8"))[1];
const out = join(build, `weight-trend-${version}.apk`);
console.log(`SDK ${sdk}\nbuild-tools ${tools}\nplatform ${androidJar}`);

rmSync(build, { recursive: true, force: true });
for (const d of ["classes", "gen", "dex"]) mkdirSync(join(build, d), { recursive: true });

// 1. The trend engine: the shared TypeScript core with types stripped.
run(process.execPath, [join(root, "scripts", "build-engine.mjs"), join(android, "assets", "engine.js")]);

// 2. Resources, manifest and the (flat) assets folder.
run(join(tools, exe("aapt2")), ["compile", "--dir", join(android, "res"), "-o", join(build, "res.zip")]);
run(join(tools, exe("aapt2")), ["link", "-o", join(build, "base.apk"), "-I", androidJar,
  "--manifest", join(android, "AndroidManifest.xml"), "-A", join(android, "assets"),
  join(build, "res.zip"), "--java", join(build, "gen")]);

// 3. Java -> class files -> dex.
const sources = [...walk(join(android, "src"), ".java"), ...walk(join(build, "gen"), ".java")];
run("javac", ["-nowarn", "-Xlint:-options", "-source", "8", "-target", "8", "-encoding", "UTF-8",
  "-bootclasspath", androidJar, "-d", join(build, "classes"), ...sources]);
run("java", ["-cp", join(tools, "lib", "d8.jar"), "com.android.tools.r8.D8", "--release", "--min-api", "23",
  "--lib", androidJar, "--output", join(build, "dex"), ...walk(join(build, "classes"), ".class")]);

// 4. Add classes.dex (aapt's "add" stores it under the name given, so run it in the dex folder), align, sign.
run(join(tools, exe("aapt")), ["add", join(build, "base.apk"), "classes.dex"], { cwd: join(build, "dex") });
run(join(tools, exe("zipalign")), ["-f", "-p", "4", join(build, "base.apk"), join(build, "aligned.apk")]);
run("java", ["-jar", join(tools, "lib", "apksigner.jar"), "sign", "--ks", keystore, "--ks-pass", `file:${passFile}`, // the key has the same password
  "--out", out, join(build, "aligned.apk")]);
run("java", ["-jar", join(tools, "lib", "apksigner.jar"), "verify", out]);
console.log(`Built ${out}`);

if (process.argv.includes("--install")) {
  const adb = join(sdk, "platform-tools", exe("adb"));
  if (!existsSync(adb)) throw new Error("adb not found");
  run(adb, ["install", "-r", "--user", "0", out]);
}
