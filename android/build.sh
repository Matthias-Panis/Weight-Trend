#!/bin/bash
# Builds and signs the Weight trend APK without Gradle.
#
# Needs (Ubuntu): sudo apt-get install android-sdk-platform-23 android-sdk-build-tools apksigner zipalign dalvik-exchange
# plus Node 22+ and a JDK, and a compile-only Android 15 framework jar for the Health Connect APIs:
#   org.robolectric:android-all:15-robolectric-14663667-2 from Maven Central (set ANDROID_ALL_JAR).
#
# Signing: KEYSTORE (default android/keystore.jks) and KEYSTORE_PASS. Keep using the same keystore,
# otherwise Android refuses to install an update over the existing app.
set -euo pipefail
cd "$(dirname "$0")"

AJ=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
AA=${ANDROID_ALL_JAR:?Set ANDROID_ALL_JAR to the android-all 15 jar}
KEYSTORE=${KEYSTORE:-keystore.jks}
: "${KEYSTORE_PASS:?Set KEYSTORE_PASS}"
VERSION=$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' AndroidManifest.xml)
OUT=build/weight-trend-$VERSION.apk

rm -rf build && mkdir -p build/classes build/compiled

# The app's trend engine is the shared TypeScript core, with types stripped.
node ../scripts/build-engine.mjs assets/engine.js

aapt2 compile --dir res -o build/compiled/res.zip
aapt2 link -o build/base.apk -I "$AJ" --manifest AndroidManifest.xml -A assets build/compiled/res.zip \
  --min-sdk-version 23 --target-sdk-version 34 --java build/gen

# dx (dalvik-exchange) cannot desugar lambdas, so the Java code avoids them.
javac -nowarn -Xlint:-options --release 8 -classpath "$AA" -d build/classes $(find src build/gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=23 --output=build/classes.dex build/classes

cp build/base.apk build/unsigned.apk
(cd build && zip -q -j unsigned.apk classes.dex)
zipalign -f -p 4 build/unsigned.apk build/aligned.apk

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -alias app -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KEYSTORE_PASS" -keypass "$KEYSTORE_PASS" -dname "CN=Weight trend"
fi
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --key-pass env:KEYSTORE_PASS --out "$OUT" build/aligned.apk
apksigner verify "$OUT"
echo "Built $OUT"
