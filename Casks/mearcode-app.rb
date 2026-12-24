# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.10.0"
  sha256 arm:          "af419392b3ac4f006166027cdbbb1725ec5da45d18ff931532fb8044ef541418",
         intel:        "0d9b28eb8c54dbb1812d7390fd8265da6244fa2acb2d7bca536dea1c8871eeec",
         arm64_linux:  "b8eb29b5c6fc72a3f00930e36da7898933c659ce2c95378de883dec28b60ae33",
         x86_64_linux: "114dcf9bf620a6eb3b2721f3d1d8a7776a392d21ad123aefe63dfb7eabc4ed1d"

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
