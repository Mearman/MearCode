# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.20.1"
  sha256 arm:          "ed09f424bfdb8e7d5208e5033fd98f1498b3676d1394f210be44eff10f0d4c04",
         intel:        "60b2767060db2fb713a10a41724dd0dcda82b6b20aa011cefdac74cbe1c14087",
         arm64_linux:  "953743b02af43901f5fc970d30451ec842b9785c1cbf2cb931be149ea2b39744",
         x86_64_linux: "11d4e0ddc21b99bb9e38ea5c6530e08e4797ed0afbe3ab9f6ae7e16e9145b2ce"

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
