# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.19.0"
  sha256 arm:          "9b6d7f493f8612e23a255eae19878c8121142f258b533dcbf6bd22f58b929f13",
         intel:        "09e561532d756743b273960eb789414d9158b421aec20e7a462957d6ec237fd2",
         arm64_linux:  "d953eafd5d02ececf14479b8c88f1b4467258c3f0aa7a9c921dcbcd48fbb5a34",
         x86_64_linux: "7efaaa002e395ae29406f2bfbabfb48baebf6ddd2ed35fa40453cbc4bc4bec6c"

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
