# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.38.2"
      sha256 "37bc6be23385649fd643065e467086c7db4ca8ca563d261a4bea2c76d58fd878"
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

    version "0.38.4"
    sha256 arm64_linux:  "bb574292ff6f659fe15c986347bdfc3960eaa828c478aeec6c997969fa8dd44f",
           x86_64_linux: "225a89117ed8bfa91ff23b076e51cf4f2fd2a8f2a4ed24fa89f6ae19dd2d291c"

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
