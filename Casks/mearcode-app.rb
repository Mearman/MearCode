# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.44.2"
      sha256 "a2b848b9f7a1d4511eade9f057cfe6e6d4a7d264f4c22d8036ad665f8a5ef63e"
    end
    on_intel do
      version "0.44.2"
      sha256 "70d8ecdf906cfc4f08fc7179269f5d50e70a04e3e7e3e231adf8e523711003da"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.44.2"
    sha256 arm64_linux:  "f45763c958f3e14622e71e54c4f4c22cae403ea8283495960d3910e8dd04d868",
           x86_64_linux: "f8098d50a8e5ff723567198596783629c51ccdf9728822a331f2917da564522e"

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
