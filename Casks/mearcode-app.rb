# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.26.0"
  sha256 arm:          "9638efdfc596ae5359251a2cedcc022e85c7ab51857b0e0710b639d85c288e5a",
         intel:        "de41415f3b97af9bfb1ead0e0d44473896c3297f71f84b7d99b0c5ba5e1197d0",
         arm64_linux:  "d3edd6c711934d656f238bc1230b0cfc12d59fd42271976168cbf7774abe20b3",
         x86_64_linux: "4c4b5bf974b12cc3524dc23470cfdc9e08152e07a0ee50bc583d4cf0ee9e9b57"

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
