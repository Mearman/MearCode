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

    version "0.44.5"
    sha256 arm64_linux:  "5e577c5fa11ecdd350dc0026ba2c6e55d2b6abfee15d58695938bf8857c6e834",
           x86_64_linux: "b10c6d49567af428bcab5929dd8c6f11a168bc1c2fcb2722ad0afa0496006b67"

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
