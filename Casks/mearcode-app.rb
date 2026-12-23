# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.5.0"
  sha256 arm:          "30c37a9c51c2e5950100834e8d16fcb9a232ec134ec7a90a754579f8caaef1ed",
         intel:        "cde6ce0b9816050d862cd131ee5243e60b2a3f282579f3c03f7b5f02f256f5cf",
         arm64_linux:  "f0c97c262615e691919bf836ec5bad8da27d05cf857b3c128566a16fa6302951",
         x86_64_linux: "c90407e979e7f6bd78c161b39bcada6f8dc2be52846bd10fd8676c9c34d1c05f"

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

  # No zap: MearCode shares its profile directory with T3 Code.
  caveats <<~TEXT
    MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
    The macOS build is signed ad hoc and is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
    MearCode cannot run alongside T3 Code.
  TEXT
end
