# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.35.0"
      sha256 "d0ea6f0ab7a7007d0e0e55c188e5326c64f2c2d1608350453f3ed6d2a4b2a012"
    end
    on_intel do
      version "0.35.0"
      sha256 "d8b303965c25a8e07de733330adcd1f396ecd39b680c2b0e5d45f8b4e78cda88"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.37.0"
    sha256 arm64_linux:  "24c9f5d9514ddfe43f05cfdb370c1dd1e085d9e242bd445e8a0df45b1303166b",
           x86_64_linux: "564038bd0f0da27876918993cd3acdf2fd96214c84375e224dae620baf8ec469"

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
