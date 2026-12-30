# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.34.0"
      sha256 "4ba5c71fc08f6b2d205b4577bafdd5c4f9274c0af8b8cad4a2476c0a444fa241"
    end
    on_intel do
      version "0.34.0"
      sha256 "975aaee5cede65cf7fd94b70b077a8367d99f800840ee1034c4bfbb8ada0baf4"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.36.2"
    sha256 arm64_linux:  "b065973dbaa028c9f4ce5004f0ad8ce136e6a256dd2165b2dc44b10480a26d8a",
           x86_64_linux: "de933863a0c4794e8d235ddd319fb6f3d6e054ac59d6a1054e98eab022dc8682"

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
