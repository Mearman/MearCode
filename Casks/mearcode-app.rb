# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.3.0"
  sha256 arm:          "c88794690940a84614fd1620e329da7e68999b991d0e748f121d2f1191fdb577",
         intel:        "24b70e121cda7ec775f4fa57b96481063c2e0359382b550867b21ea3c18425c4",
         arm64_linux:  "e7f15ef8ed9ae2b7e20b4eea22ec3c035ffe881c68e2df2f9e4146f599dd7058",
         x86_64_linux: "0c7b765ed99d70c53e5ddf4c4cb1e829a71885123577fbdb9c7b42c85dc498b1"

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
