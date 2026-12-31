# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.39.0"
      sha256 "300cd9857f112881c692ca37b712758464254c278f0297da8d018c0b3430ce79"
    end
    on_intel do
      version "0.38.4"
      sha256 "cfebb862642d941aab8d24cfc49870115b6e8eeae5453a44f2665894a00074bc"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.39.0"
    sha256 arm64_linux:  "eafcb0513fe50f2f3bcbef84ca8058e51095336fc16bbac1070c2c20efe04b2d",
           x86_64_linux: "224a31f5aae6c717ec5abbe7b91a3f4de4b7742db9f733f24e01ed2984d99218"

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
