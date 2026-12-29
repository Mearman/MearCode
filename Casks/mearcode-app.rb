# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.32.0"
      sha256 "54e74265aa6007b0183e4c401b8fa687a0d5dcf89cae36608e0a51ab52e76603"
    end
    on_intel do
      version "0.32.0"
      sha256 "5393e094b85077c38bfc6c386ab665735642ceabbd816a14f2e60000a72ce866"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.33.0"
    sha256 arm64_linux:  "8e200ffb7de14a51c2b007e9c1d89a09072614ec27fe0b7ff1c3df68b35e32de",
           x86_64_linux: "701ad0672d9b27c72189fd7c65d5ab3e47f880ed34cc20dc89df50fd6a6399c1"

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
