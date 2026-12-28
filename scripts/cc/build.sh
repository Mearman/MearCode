#!/usr/bin/env bash
# Temporary, not for merge: builds one app of the checked-out revision for an emulator or a simulator.
set -euo pipefail
platform=$1 app=$2 number=$3 out=$4 temp=${RUNNER_TEMP:?}
if [ "$platform" = android ]; then
  if [ "$app" = expo ]; then
    export JAVA_HOME="$JAVA_HOME_21_X64" T3CODE_ANDROID_VERSION_CODE="$number"
    cd apps/mobile && vp exec expo prebuild --clean --platform android --no-install
    args=(-PreactNativeArchitectures=x86_64)
  else
    export JAVA_HOME="$JAVA_HOME_17_X64"
    sudo apt-get update -qq && sudo apt-get install -y -qq ninja-build
    cd apps/mobile-nitro && vp run prepare:native
    args=(-PnitroUIAbis=x86_64 "-PnitroVersionCode=$number")
  fi
  (cd android && ./gradlew --no-daemon :app:assembleRelease "${args[@]}" > "$temp/gradle.log" 2>&1) || { grep -n -A12 "went wrong\|error:" "$temp/gradle.log" | head -60; tail -40 "$temp/gradle.log"; exit 1; }
  cp "$(find android/app/build/outputs/apk/release -name '*.apk' | head -1)" "$out"
else
  if [ "$app" = expo ]; then
    cd apps/mobile && vp exec expo prebuild --clean --platform ios --no-install
    (cd ios && pod install)
    project=(-workspace ios/T3Code.xcworkspace -scheme T3Code)
  else
    cd apps/mobile-nitro && vp run prepare:native
    project=(-project ios/ReactNitro.xcodeproj -scheme ReactNitro CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=NO)
  fi
  rm -rf "$temp/dd/Build/Products/Release-iphonesimulator"/*.app
  xcodebuild "${project[@]}" -configuration Release -destination "generic/platform=iOS Simulator" -derivedDataPath "$temp/dd" \
    ARCHS=arm64 ONLY_ACTIVE_ARCH=NO build > "$temp/xcodebuild.log" 2>&1 || { grep -n -E "error:|fatal:|FAILED" "$temp/xcodebuild.log" | head -60; tail -60 "$temp/xcodebuild.log"; exit 1; }
  products="$temp/dd/Build/Products/Release-iphonesimulator"
  tar -czf "$out" -C "$products" "$(basename "$(ls -d "$products"/*.app | head -1)")"
fi
echo "BUILT $platform $app $number"; if [ "$platform" = ios ]; then find "$products" -name '*.jsbundle' -maxdepth 2 -exec shasum -a 256 {} +; else unzip -l "$out" | { grep -E "bundle|hbc" || true; } | head -5; fi
