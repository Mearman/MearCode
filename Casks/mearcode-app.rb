# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.2.1"
  sha256 arm:          "7687b094d5d185050576f9e91c82bad82e89b7507fc2543e57a06271a35ca6ef",
         intel:        "f8586d779b82f7ab4ca38c04b6f31a6014dad863a3c53145e400c689c2513667",
         arm64_linux:  "a23b8c37b5ab8656e9c67b672078dd5fe6db6fecb0a9a7f2755ca843fa8034c2",
         x86_64_linux: "d7b4fade01fdea99096b1ff5dca9f5e0de83ab7b0955191bbe72dbafe568da32"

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
