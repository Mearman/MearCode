# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.15.2"
  sha256 arm:          "0a52977dd2c3978f91e6aa260f9bed56c9c5ad9c27e34ad8deb6d2b931a46e02",
         intel:        "efe16dd463806d3a4c38e13368d588bd35d679a323d9328cf3ec0f5cfcfff73f",
         arm64_linux:  "2184361b0b6a078bfb1925dc5c43a904c22353eef845bb16e2c6c64709e7f126",
         x86_64_linux: "7e50b1f473123cf01d1878b03e6b209255ae2e89bd58b39f65900c74243a8609"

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
