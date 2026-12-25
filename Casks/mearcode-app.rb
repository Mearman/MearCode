# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.15.4"
  sha256 arm:          "8e32a10ab01748397a9165858d789aac4abce4d3c9e5bdc8c1d8ad7c4cbd0043",
         intel:        "4c0b1eee88d3c75e3cffcb3ffe5958af657d05fef1c510d792f4971ea32320f7",
         arm64_linux:  "f3ccfc879e5a9149becaa30fdfc21d1b0fd93f1ebb5c657632820dd6919cd167",
         x86_64_linux: "5d314a76eb4ba9809cb93cddbc95dab6c33bff9edd309e64b0524f248b5e7b56"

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
