# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.27.1"
  sha256 arm:          "3e2843c5adefefd3d037d45adc95650539f49a1991253bcdb9925b1b619de0af",
         intel:        "88b02879cb6b167044c54cda1a491cce1175213248193c20585035277549b183",
         arm64_linux:  "3d07fe0585605b3d32aee7eeb9e533cfec5ec0944c14a7c9ea3f955b5ace67b6",
         x86_64_linux: "be6aa3d47f5cfc0e8ef4a493fdda389b5f1298eba8490644fa5d7a11cf5ba1e5"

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

  caveats <<~TEXT
    MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
    The macOS build is signed ad hoc and is not notarised: after the first blocked launch, allow it
    in System Settings > Privacy & Security. It cannot update itself; use brew upgrade.
  TEXT
end
