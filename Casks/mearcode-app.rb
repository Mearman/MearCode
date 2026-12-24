# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.11.1"
  sha256 arm:          "7b5acaefc602ba28fc26268b1d41706a9709e85417be7c0516d474f1b92e91f7",
         intel:        "d7da5eb1b854708aa4a11df8d491f56d94e5806ceaded8d2ca1170deaadc70a7",
         arm64_linux:  "996cd3ff80a878d6fd133a091668b69ada97ec54fa330d16beade85aeee1f47c",
         x86_64_linux: "8d97514afc205942474d7e4be9a21a3e46712962f00aac91ea65aa6dcab7fd8d"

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
