# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.36.2"
      sha256 "734792311fce8a0c7990ab1111b00354d108d151cc67d2517bf0d52a05fd18f9"
    end
    on_intel do
      version "0.36.2"
      sha256 "6e5daeba330c11d82ecc246363ac41ec99f59036d456db4d9571801cb62486e5"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.38.0"
    sha256 arm64_linux:  "2c4b0d331091b33c2e84211b522bc9f3c51954a9a32140ac17188e732d7af3c6",
           x86_64_linux: "3f5b4dd93b6749ad098136d83a02644febb6628b685ec3488bcf5ee8f75b77b1"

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
