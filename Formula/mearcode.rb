# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.20.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.1/t3-0.20.1-darwin-arm64.tar.gz"
      sha256 "0d192b08491c8002f7464f0c19c7d7ba6078b1c15ffbd560774f559b00e92036"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.1/t3-0.20.1-darwin-arm64.tar.gz"
      sha256 "0d192b08491c8002f7464f0c19c7d7ba6078b1c15ffbd560774f559b00e92036"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.1/t3-0.20.1-linux-arm64.tar.gz"
      sha256 "cc4fe364e85bbec4a32e7f435e0ba6da0305db532010ed6c274987aeeb334e90"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.1/t3-0.20.1-linux-x64.tar.gz"
      sha256 "1278af2462831a7ef61ee9307923a64ea1fc6e5004ab5777a730c82677e16525"
    end
  end

  def install
    libexec.install Dir["*"]
    # By absolute path, not a symlink: t3 looks for its helpers beside the path it was run as.
    (bin/"mearcode").write <<~SH
      #!/bin/sh
      exec "#{libexec}/t3" "$@"
    SH
    chmod 0755, bin/"mearcode"
  end

  def caveats
    <<~TEXT
      MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
      The command is mearcode. Update it with brew upgrade, not mearcode update.
    TEXT
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/mearcode --version")
  end
end
