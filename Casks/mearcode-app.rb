# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.9.2"
  sha256 arm:          "1226dc3b51409933159d4a3da6e148574cd1e1121b2da9713a18002056f8db50",
         intel:        "3279f297ae88eccfa2740923ada3be9f37ed83b1536cc35de2a88cb060476bff",
         arm64_linux:  "d43236788c629dc2e5d5d80afee4e91ade0774a194ad28f5a2ecd2f0e3328a94",
         x86_64_linux: "24b675bc2d1888aa9be676f485d773ef4c8c41371ea103f97d88821aafd8b76c"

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
