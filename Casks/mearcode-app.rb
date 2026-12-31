# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.40.1"
      sha256 "293dcad032d850dab7d6570100137a5a0d3c0a1866bc5120b67d206927858cd5"
    end
    on_intel do
      version "0.39.1"
      sha256 "eade7346a2e163ffd97740164055fcf1ef7aa145c5661e5281d21378ad07fc60"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.40.1"
    sha256 arm64_linux:  "5ecaa503ef1fe37fb541bf1943c8aa08369521a39913cc7254d28f1ee9828bf7",
           x86_64_linux: "a9bd00828ca5f92d003dcc5b778334173834dbe46f21a84e8eaab0a7898d6809"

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
