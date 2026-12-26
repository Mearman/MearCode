# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.18.2"
  sha256 arm:          "ce2c521c7cd80ba547ca46148ac95844380a5ce796a2f138480c095a4b3c17fe",
         intel:        "7ee3dbdd0bb8ace8851c8ff91e92a1541c9edcfedd6b63c40380cfc6b3aca80b",
         arm64_linux:  "2623a30990758872fa5c3be4e4f612745309749e10973a5b1baef3205e8ec53e",
         x86_64_linux: "65ab017055972ad98d442dd68dbcf4b301da3d297a38957b3ea793c07779ddae"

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
