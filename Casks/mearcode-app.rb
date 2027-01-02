# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
cask "mearcode-app" do
  on_macos do
    arch arm: "arm64", intel: "x64"

    on_arm do
      version "0.43.0"
      sha256 "883d703d291add4b1ed9e46b7021270b02589b49b62f7a13ab63f24996197785"
    end
    on_intel do
      version "0.43.0"
      sha256 "6c6b84402fc38075213d4cfb694ceb7fa10096378229b32fd56c72523631e7d1"
    end

    url "https://github.com/Mearman/MearCode/releases/download/v#{version}/MearCode-#{version}-#{arch}.dmg"

    depends_on macos: :ventura

    app "MearCode.app"
  end
  on_linux do
    arch arm: "arm64", intel: "x86_64"

    version "0.44.0"
    sha256 arm64_linux:  "973960e5c71a393a15aac92d46502c9f7583cf4d689a03faaccb717664c9913c",
           x86_64_linux: "53e3a6aec0b10e4a26adefd050c931640513ac9e228fdcb1e47eae7f9f3e376d"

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
