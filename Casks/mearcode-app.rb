# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.20.2"
  sha256 arm:          "5a4b3895332a427184e2c08bdf08c47ba4a2b21166f449f54054009a0c526172",
         intel:        "e8ff61381b37172c0d997ca7a2340bc319bd6cc911ebc6d836def1a05344dfb7",
         arm64_linux:  "2c402c2ac0fc291b9c4362ce9f0e5890ca137d744352895d9d90e0294c64aad5",
         x86_64_linux: "918fe124f76c60a9f2036b235b7526efec27bb73993546bc784af8021ef9a3ca"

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
