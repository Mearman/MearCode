# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.17.0"
  sha256 arm:          "0aa93b810f8a479a30ea9897e8e836708338d4cdc568f904ddd46c2c17b64f17",
         intel:        "c8b2bd210b7dec4f1e3969940960394e51043dcd2299556a2973666e56e2cccd",
         arm64_linux:  "dda943c8585dcfbbf7776e2a456f3a9bd156b6c714c3665f4d0d5002b360174b",
         x86_64_linux: "cdce9d5e438e10cd53451ddf7a5d9898d8984b4b5ae6f977916c7133714e240b"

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
