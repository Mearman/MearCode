# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.39.0"
      sha256 "300cd9857f112881c692ca37b712758464254c278f0297da8d018c0b3430ce79"
    end
    on_intel do
      version "0.39.0"
      sha256 "8d0674f565808675d1af0fc67a8adf3fb3e98b968ea8824d7b76ee59c3731f91"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.39.1"
    sha256 arm64_linux:  "1a849fc2d7c6d84e6fbf0070938a7dac505842f6bcebc924b2c5ebfbeb29e95b",
           x86_64_linux: "4efb51a090ce7834e419c224e348247ce59fc45be119dde9ea82941b0b1141dc"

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
