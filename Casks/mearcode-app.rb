# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.25.0"
  sha256 arm:          "02144dff0dbc9a0a640ab55a33e3179222576abd944c9555c1bf1380fa468c0a",
         intel:        "07c257ebfcc18def8f9761f23f27d2b723b86aef064849b21f9529e830dc2f96",
         arm64_linux:  "d72a9ef783d8252688e3bd7c019afa11cf848fa595b897702fd96c372c67239a",
         x86_64_linux: "e4891051b4f8b0fd0d56ce0874d86c908b8ac6cd653aa9400f50eb46d37b3c4c"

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
