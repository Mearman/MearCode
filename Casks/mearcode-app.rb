# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.30.0"
  sha256 arm:          "dacb8b3769c553fa47049c72914102e0e63f9e69870313c1fbf8cfdfb451afca",
         intel:        "596112026c4d29f0f4dcabf0b7b1444b00b82785a7ce54ab3f67f23a8fe26964",
         arm64_linux:  "7313f80cdd42443756d98505e46c74dff4621b660ed6715c82d75a4138f0697c",
         x86_64_linux: "6e282cd11e545922a70513a63bcc92d9874d21c597ef1ce22bbb4ea528df5750"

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
