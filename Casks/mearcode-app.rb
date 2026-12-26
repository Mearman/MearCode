# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.18.0"
  sha256 arm:          "03808c19b7608d7b73b404895befa9f80bba0c603be7b8aa5f10b60ee1a8952f",
         intel:        "476b22bfce957ac3a07bd02e47d63c30caf90a1caebe9c634c6832f394885a84",
         arm64_linux:  "084df6d01032262e43ab102b5af2591dd753ee8b7f064a090f07e4994a8cd20b",
         x86_64_linux: "bedd37305caa617e1a8a14b02a99cc85c8076a2c987b5a75a3d9ce79751b7763"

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
