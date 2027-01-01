# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.42.1"
      sha256 "4db1f5642a0a93ca5631048fad5c976a29e7c6e2616e7d211c3c1428356fdf8a"
    end
    on_intel do
      version "0.42.1"
      sha256 "2c62ac0d6cd8e36892d1b2ce0057a4bdd91869ab83f1fd08c486222024b1deac"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.42.1"
    sha256 arm64_linux:  "c2ed1aac57749a6f5f736c3c5928aba951aada59da9b4ba07d1e7330fd13849b",
           x86_64_linux: "d59c84e4a5030c89cc21926731d6bfe14cbc05a7d69706e98383f452ab88f050"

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
