# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.6.0"
  sha256 arm:          "52fdb5df5ee8bb2f8a8334128e2a248ed278ef0390e9b534f1edaef57736f8db",
         intel:        "f6fc941900ceed745107011f4f751af9da08ac1974f7a315867d294d1c3c4d27",
         arm64_linux:  "0d63751fc946135cb986fc4a1d71e9acc4445a0c9f150df6ebac643dbadb34f3",
         x86_64_linux: "21b478d8c5b6ea19b12e907f35843a37a67af36eff7de5db363db458f3371d08"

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
