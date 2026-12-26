# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.23.0"
  sha256 arm:          "7121930f91a3deb2f2bcd6946a42e45140e389237524608b311b08be5b2318ff",
         intel:        "a6a5e938d9c7a98c8cc960cfb4fe66b5ce18a92890a57d29a0f175a6af9e1425",
         arm64_linux:  "2b8b4c6aaf3a903809d69d874f326141822abce143562a5ebaade770a88a8c39",
         x86_64_linux: "0a5a4cfb4ede3c5c328cac2e1ccf51eae887241d8a32549c754eb95266b9e241"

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
