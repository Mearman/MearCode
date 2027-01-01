# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.40.1"
      sha256 "293dcad032d850dab7d6570100137a5a0d3c0a1866bc5120b67d206927858cd5"
    end
    on_intel do
      version "0.40.1"
      sha256 "aed6c6a3727eea8c44025df13874d51ab127182f61a10e70f0e589835828adc9"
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
