# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.33.0"
      sha256 "295005ceda793af9b7c1ba3f43fbee22b86049efaa0c6a6a3a764c82183dff73"
    end
    on_intel do
      version "0.33.0"
      sha256 "b8c674b4a692f51e2942dff8950620c1b0e1c4764e2075af44d7328eb5cac209"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.34.0"
    sha256 arm64_linux:  "758076fd2d34b2c0f94ed87b71aa845ecd57bc9ef7e07d4393d6c11531ec68de",
           x86_64_linux: "1cbae7ee1e1608e40560f089cac58f1e584c457228283c03d9579c4115dc4923"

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
