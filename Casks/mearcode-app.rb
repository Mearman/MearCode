# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.11.0"
  sha256 arm:          "bf42283bd6bc5b339107097bb295ee58883c8310fd896c602b23291b888915fd",
         intel:        "2253672ed630c5dbe1a367dc0de2e124dab5c21f116432bac5298c1a92a0f97d",
         arm64_linux:  "1c0e13942d9984b10d6f3d24207f8c76336304deedd6786ce551e6cbd0d410c0",
         x86_64_linux: "81cec9b15adf903896df313e71d9bb5c6fec73f5efd349d17f0f61e104d98c69"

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
