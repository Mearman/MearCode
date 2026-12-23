# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.4.0"
  sha256 arm:          "40c313cd4431a7b930eefab4d42af7777861f4ccaf460196ff471f15ac19401c",
         intel:        "f1a4b5d9d3dea80edc0be61fbcf7eb2e5d2f24ecb3bd5f8571c875b15da8fc7f",
         arm64_linux:  "53f8e3af240ca483d90cec5d9b6a412d81668e37b8a27c51b325ab20d28e0f12",
         x86_64_linux: "f91fd3726f351b24bf6ef85b48a6fdd0df8634e040214d893680bbfa2d0afd5f"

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

  # No zap: MearCode shares its profile directory with T3 Code.
  caveats <<~TEXT
    MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
    The macOS build is signed ad hoc and is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
    MearCode cannot run alongside T3 Code.
  TEXT
end
