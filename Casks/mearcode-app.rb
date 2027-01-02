# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.44.5"
      sha256 "c121debaf3d37db4d21f75a3fc0fa1942648ec5afb451cdfd18091307396a9e9"
    end
    on_intel do
      version "0.44.6"
      sha256 "60d669461a5612b0e27d40499b80f0f6f5f18d7599c6bd3dcf8b72bac3587b17"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.44.9"
    sha256 arm64_linux:  "e73f1c692d3d98393c198ed5e40380e37e05574cb21f5592769650a87767cc92",
           x86_64_linux: "f461fc89d24f08fc1e6ed9571482ed5f0a6344436992933411ab1b12d9ce8409"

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
