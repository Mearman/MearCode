# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.25.2"
  sha256 arm:          "14705614637e40dacb15b5617696b31364c0f1a38f5ccdf08c304e5db981399a",
         intel:        "59bc355c121541a7298f4076aadd4d9c3cec3cffc18335181d91d6de56fe4b37",
         arm64_linux:  "74060f7ed1e9ab39207568d7ae5f98ac28bf91a44b2ff0f2fa44ade59e56e998",
         x86_64_linux: "c7313c9882adca7126a41bd7a25d9eb6c3f4993871bd66769827cea13d5adb7f"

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
