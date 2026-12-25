# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.15.3"
  sha256 arm:          "d327432b06ec324fb5158c911684fdb3441778b4b8b54693aed591fa36b76ab7",
         intel:        "3049e1c4d9bef3187b86827b453420d39ce533ea717aaf002b114f18d9bef01c",
         arm64_linux:  "05e561a626ad9caf74a05d803fa19b4205f87598a55773965f7af2b6d6f481bb",
         x86_64_linux: "f1d69cf5b37c0c71aa069b82507315c3af40a7a67ee77a19d0d5d2808a92f3e2"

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
