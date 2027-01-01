# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.41.0"
      sha256 "035fe1135436676632444293be4e1f9a5d6e604fdfbb1e5342a4af78d2c1ba4c"
    end
    on_intel do
      version "0.41.0"
      sha256 "6e1ce345716fbb8abc06aa3c9cb2f4c51032927b19cddb8d9611c90777e71be5"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.41.0"
    sha256 arm64_linux:  "010a7ae6ee453f9de35ed5ec3ba92f24a61713d8bf7c56a7eeee4e192c8ae2b5",
           x86_64_linux: "ba9d82db0c12e4e9b114e9057a22f17bbbda57ea10cd58880f4101947cd7094a"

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
