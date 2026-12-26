# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.24.0"
  sha256 arm:          "403ce036d63eb3e65b6507626c887dd45302b7efefbfd8d1f0d660807e0c8289",
         intel:        "0770ba4966ab45cf52de3f78fc0996e3d9229b62fb3e6c753e7e56ac653d8065",
         arm64_linux:  "8d654e34dd305845dbea853a4a1d7805106dcb41a504c4b2d76845ab7e90abf1",
         x86_64_linux: "9a5d89bc896b19994d84242bdd476a9779db58d5d1be5e932c1eabb2a3bd5259"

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
