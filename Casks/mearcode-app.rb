# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.28.0"
  sha256 arm:          "8715e377e159d34c6fbdf11371156f84e427d004a3f07d9713670175f881da57",
         intel:        "3f1b862696d29953384f315eb901e72d57a4059aeb9b9f2ac78d77acd5d3f4ce",
         arm64_linux:  "48491e5e25d3c76d865dc062763ff4e40e36c32b0ccc417644280859a890f754",
         x86_64_linux: "1c57f7ae41c30fed40ded44eb5b6583d35594da057c195874c7424717d8ff411"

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
