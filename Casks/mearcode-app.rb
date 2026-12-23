# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.9.0"
  sha256 arm:          "c2c52bc49719eac1a602fc6b36691ec7fd3ae6c4e3368ae78cb437ff2490d9b8",
         intel:        "db849675d4cfa74da159c008df5200f4d534edfcf365b8208c48698ce7a8a1e0",
         arm64_linux:  "c00a157ca76b73f455df51b69387d0612e8076a7938445c4a3007d2c6d967f93",
         x86_64_linux: "ec6f086b89325cbc4df32f43185cf44bddd2f35066f46b4270ed287230aa59c5"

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
