# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.44.2"
      sha256 "a2b848b9f7a1d4511eade9f057cfe6e6d4a7d264f4c22d8036ad665f8a5ef63e"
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

    version "0.44.4"
    sha256 arm64_linux:  "e8532e5999d30e61d8fd5c16d9c30d03f98c77fa0cef66df09fa37b61e0b16e4",
           x86_64_linux: "2031e63ac43b025c5391554be39f4dbb3a0cc404fb82c5f49019e056bb12e157"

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
