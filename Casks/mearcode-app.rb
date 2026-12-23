# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.7.0"
  sha256 arm:          "1820ba4054af7b557ca3d2c9aa36aa45a3288dace0d424f0785ddadcf7f2697f",
         intel:        "01bcb8c369ce7e831fafa26b59b031b2717afc0c9ce98de627323d3e57d98be0",
         arm64_linux:  "9e9495b8a5515723541c916337fd993cf538c6f887798ee0c02ce0bd46892a35",
         x86_64_linux: "805ffd97351ffdfcfefd5ca4c2278bbc46cbb091890006c9d611f133a546e221"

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
