# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  version "0.9.1"
  sha256 arm:          "08388b6d6dd06b9eea5372bc198b64e3c5e80925573b8e4d75c119f33c6c42ef",
         intel:        "5ad1ad3531472a17700b3a1bfb09d4813c5e9ec815077f6bb26867fe560ad570",
         arm64_linux:  "64fdfd58a5710dc72388e0cca962d6d998c9c55953c7df6a1997e088e185ce4d",
         x86_64_linux: "e36c472a3356b2e3d3acf28c7e56cc9503289aa6fdb7d44fe5da7294c20a76c7"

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
