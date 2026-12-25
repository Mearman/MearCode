# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.12.0"
  sha256 arm:          "fe787185e0d5788bf07cf381d14532e8bdf643024c3cd398a44df0be00d909e4",
         intel:        "6d4143a09c904b8b17cd465ee891edb1f09b7b3ff1e2c4a4f211ebc47c66d10d",
         arm64_linux:  "a6881e03ab18e64cd3fb24d478c3fab865d163b38428ab005607ef6d7bafeb9a",
         x86_64_linux: "0a55a1d56966157418deeb10d1378577eaa029b47ae29ddc8853855aa2f2b2e2"

  on_macos do
    arch arm: "arm64", intel: "x64"

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{arch}.AppImage"

    app_image "MearCode-#{arch}.AppImage", target: "MearCode.AppImage"
  end

  name "MearCode"
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"

  livecheck do
    skip "Written from each release"
  end

  caveats <<~TEXT
    MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
    The macOS build is signed ad hoc and is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
  TEXT
end
