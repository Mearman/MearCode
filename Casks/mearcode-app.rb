# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.16.1"
  sha256 arm:          "c133ec2450087a329aa411447c0cbd45617a979dd9c6f8da870ebf0eea4218c9",
         intel:        "6de67ce5e614e53cc9f45fa3f969ccd7a34711a8f7df2be9c15f1635fff0e575",
         arm64_linux:  "1f8483c21c8f2cbd51b97dea14a0896ef3e5320affb8b5fc374f8f5dabd0fdd9",
         x86_64_linux: "b10af4a2aa61357fefcf05df2a345542f9c619bd04150c324363b6a5f2f6d69f"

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
