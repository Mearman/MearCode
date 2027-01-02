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

    version "0.43.0"
    sha256 arm64_linux:  "63a08329533612a851633349ce242a42671cb8bb316c8c600e141067350a2a00",
           x86_64_linux: "bbd1e806381737fc63f755bccaa23b68ce3bcd6fefc12e3ff3cd8af069cbb745"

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
