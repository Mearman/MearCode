# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.15.0"
  sha256 arm:          "fe5ec716db4ce0308af49420b7b5185e05db513dde03c5dea713d92a3e46cb95",
         intel:        "ec52cd3b71a7e2d93222e64b34a0bcd45a9c235c567fdea5a8d1c78d11784221",
         arm64_linux:  "4f9bffe609b225e83c7bdd57aa7c074f9f216034c9c6c6743064ac6305009608",
         x86_64_linux: "4495b84c9254d52f8b26158cd70034241352c0c289ab7e9c14f4bab4a282c809"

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
