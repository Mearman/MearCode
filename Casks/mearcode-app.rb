# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.25.1"
  sha256 arm:          "d236ec920cc44f8ac255ab320f1462a4f0e1fefcdf5b9e4cb0fbaf2072c2c8e7",
         intel:        "fdfd0a9ceccd4040fdbedb0cd4449fae924884bdf75ecb5c6caa98f76cd179e0",
         arm64_linux:  "c92a7f0e5dde50eb555c08ee01be38030878986c3f243f15faeb301cdb16ee2a",
         x86_64_linux: "3b717cfee0dcdd664d13e2d419ba7b617f648acd26b00f5d92ca108f8ab9380e"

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
