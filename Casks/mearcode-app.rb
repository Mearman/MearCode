# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.2.0"
  sha256 arm:          "1281c205a45bab709b4dd25bef5c161d6366774a22aa612d76bb5094a9939c74",
         intel:        "9fc3bf9891211d42d0ca7de26ddbd413cf188c2ee01c76f5f79fa39565af101b",
         arm64_linux:  "94d65a03fe20041ea12dc7b8e74dad44b7b519c87e79186d0861c051183045da",
         x86_64_linux: "5e90d5ae7d941c10cf72d45b12be8076373e6184a7b517eb81a285527e0ff0a9"

  on_macos do
    arch arm: "arm64", intel: "x64"

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{arch}.AppImage"

    app_image "MearCode-#{arch}.AppImage", target: "MearCode.AppImage"
  end

  name "MearCode"
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"

  livecheck do
    skip "Written from each release"
  end

  # No zap: MearCode shares its profile directory with T3 Code.
  caveats <<~TEXT
    MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
    The macOS build is signed ad hoc and is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
    MearCode cannot run alongside T3 Code.
  TEXT
end
