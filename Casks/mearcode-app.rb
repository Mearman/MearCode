# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.27.0"
  sha256 arm:          "e5ddbdf607ffda12ca8cfeb45cfc70606ed44838e82ff043fbfd2f996a3d859e",
         intel:        "8c595830c91b6b4039aee91235a4e53f14adab6d0934789e03d00e0bb5af2c21",
         arm64_linux:  "693adad0e30897b063ebe8e44abcaaa1afb36e4e066f600183f9f75e25a888a1",
         x86_64_linux: "29760ba616542d831f6c46a90cecce7dbe46b78500162f95f217af7279bd6ee7"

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
