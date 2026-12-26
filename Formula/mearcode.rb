# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.25.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.0/t3-0.25.0-darwin-arm64.tar.gz"
      sha256 "66716cadc37dfb31ed95d350811062ac92a8473b37bb94c44e9d5a6503d73509"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.0/t3-0.25.0-darwin-arm64.tar.gz"
      sha256 "66716cadc37dfb31ed95d350811062ac92a8473b37bb94c44e9d5a6503d73509"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.0/t3-0.25.0-linux-arm64.tar.gz"
      sha256 "b22020f5e676a68ccae176006ad44c1a591bac02d6f7687a428258cc39ef79eb"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.0/t3-0.25.0-linux-x64.tar.gz"
      sha256 "efcc033f9335045f64e0a887cbf8fed4da06ffca9376e9decebb231ee89d0ead"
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
