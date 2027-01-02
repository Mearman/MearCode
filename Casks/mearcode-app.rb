# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.44.1"
      sha256 "3a78ebcc6c89e721fd541bc496ea16f9dfb2c6c4729813ce887a358c38af0f62"
    end
    on_intel do
      version "0.44.1"
      sha256 "7f8e641e3d4296188000c23cc0ed2997ac881e5fa1d8c0fb13b6fce2f7148f25"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.44.1"
    sha256 arm64_linux:  "edd31c3d793ca24fad871044cc247d44ee5eafe3995366e889edb45627479670",
           x86_64_linux: "07acb3b2a31dcc650264a2562f90d08478d47f8fc04afcf823fd1ce1cc500a43"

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
