# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.38.1"
      sha256 "399d93da7ede17c3dbb1f0d24c20ad541db86d8818445f1cc9332dff48df4a90"
    end
    on_intel do
      version "0.38.2"
      sha256 "88c832a659810684e885b47e511844b379b3c5f84dac5b337abaf833f0608329"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.38.2"
    sha256 arm64_linux:  "30f94c852dbeae5b90203c8f5bfcbde5df2b13eccaa50978ba6ffa35d8f6ec11",
           x86_64_linux: "1fba40dae1f415c684b25abdeb1ab9e70bdd1655bc2df44949a2adca4446d42f"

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
