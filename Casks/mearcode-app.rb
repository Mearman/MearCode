# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.31.0"
      sha256 "11bddb86bd73b1c7083c6b972d6eb0f27adb187154a1ab7030d0d5d989244774"
    end
    on_intel do
      version "0.31.0"
      sha256 "2f293b859f9fbae40ab5ec11054627359c720e96526bdcd714c9c647ba1df9b8"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.32.0"
    sha256 arm64_linux:  "3e59f5e11a14b1a547c4d075f53e89e719041d155de8cb30ea3c793b94996bc8",
           x86_64_linux: "2a1e2d6f423d24060b9aa91f4904d30ead2367013607ac4487b9a80b89298232"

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
