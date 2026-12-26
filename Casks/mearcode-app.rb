# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.24.1"
  sha256 arm:          "995269f59947036debbc24b138a298fb7e5e3f96965b1b5e1114c8a9a2388380",
         intel:        "f99ffdf3f89cc700b5f4d73f1cc18716fa179744416d5bc7488f00c8f1e518f6",
         arm64_linux:  "b91f9928dceaecd8a6af733dbe032a2b3f6e8037fb46523b647278fec2f2f165",
         x86_64_linux: "3cf33231c87016a5765cef8322da5c58dfb83ea5cde19fb0c3e257584540cba8"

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
