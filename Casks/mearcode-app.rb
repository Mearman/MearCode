# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.13.0"
  sha256 arm:          "decc6eec2ba1f774802cfbe89b25894a6d07cb5a23523eac8f41772428bf40ee",
         intel:        "d316a589f7b1d2ec3130298511f794fa56c7d0523ac62ea3b7019ba65e3ecea4",
         arm64_linux:  "789d730b0d96b99652fe0194626a0bc84c0e03ee68353c0804d7912d25fc4672",
         x86_64_linux: "5a6cdc967bece23752cbcfc5e16b76620b3a25757a0fba55308d49b8a888a38d"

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
