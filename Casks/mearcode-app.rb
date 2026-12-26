# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.20.0"
  sha256 arm:          "4f2cfaf9ccd3146f3e1021fce767da28456edefd46441e24f001aa9d7dae8dab",
         intel:        "c0569ddb41935562dc14f871ccde54508ae71e5db9657e707690b0d7c29d8dc4",
         arm64_linux:  "d51c054fdf1e4058fb0890b9a9e728e06c6addb23659feb8158873a1481f2e5b",
         x86_64_linux: "f0ea3b9ed353a99d7f8eb67e8db5c75d638531536ec5f2551b5055d13e537018"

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
