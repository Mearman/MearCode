# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.22.0"
  sha256 arm:          "bafed07e66a5be0d231883b1a9d3bdf3525b530c88187bdc566d9ce2c9af6a69",
         intel:        "02e4ae2c3ffa5cf40d605a1a268ff6687c93c5065ddcb092dfcdec0effe0bf95",
         arm64_linux:  "28aaf74259e0a3d146e8d73dfc519f10c67d29a498d72128c3dfe32b5e25f3a8",
         x86_64_linux: "c17fce1e58c04db320d502539712f7131e17e916fb7a231746af23e072226d48"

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
