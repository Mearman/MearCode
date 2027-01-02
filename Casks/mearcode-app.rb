# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.44.5"
      sha256 "c121debaf3d37db4d21f75a3fc0fa1942648ec5afb451cdfd18091307396a9e9"
    end
    on_intel do
      version "0.44.5"
      sha256 "a719fe68f7e30ba437d81f07ff5daab734910ce42ed6bb48ba071d51b53f4b01"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.44.7"
    sha256 arm64_linux:  "43bb870c27b8012c2459e39c6f97a6405c497b1abec96cf1b5dcaae418a4b713",
           x86_64_linux: "1fb477a4cfc81911caa302e078594e099dbe8e689f56801556a0c922d9446306"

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
