# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.44.4"
      sha256 "71eaf766f3dfbc0f72bb9f74782256fa7b81aee40646bbdb9b25432af6948116"
    end
    on_intel do
      version "0.44.3"
      sha256 "81633bb935dc87d0a6b45ad8d14530100fb817a529be8b30606eb9a753a47609"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.44.6"
    sha256 arm64_linux:  "562f4b0b58d28e68414dacff949671b08d28b50178ba82282b9eedd7138814a7",
           x86_64_linux: "34878ca8035080e716efd080981dcba560e6c46536cc166be725a3ba88284c1c"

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
    The macOS build is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
  TEXT
end
