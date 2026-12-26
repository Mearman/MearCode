# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.18.1"
  sha256 arm:          "66c03b820a5e668b48c2dd310ea9230cb21af01d0bd91e1e51bc3a2d0ce12311",
         intel:        "d6be325dafd5b0106c2ad239274f81ffe128009fbbfcacc1625fb96add0503d9",
         arm64_linux:  "972941c1bb5fed506c217cab74eb2cedefe5156b49496cbbe44dc5ad8c2a9b44",
         x86_64_linux: "2fb65ce4fa9ff7fb7d5479e740c0e2bcced94bc61b5c0b9952db68eed672c626"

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
