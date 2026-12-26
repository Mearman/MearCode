# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.18.3"
  sha256 arm:          "3af98745d9f4277d579010d80e426a34e2f4eec286c90a01eedaedf8006d9a59",
         intel:        "a951fbd80fef6f70177b1b9bffc00565d6baddb59dda224ed3abd58b6a66327c",
         arm64_linux:  "6b4a7284dcfdb4efc9e1105427c4d8dbbffd9d6b62072d736bd4b92aa5d78f00",
         x86_64_linux: "861c1a01e1044d4416736c056ed098caad0edb5f3ab558c40176670fa5076608"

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
