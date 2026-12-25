# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.15.4"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.4/t3-0.15.4-darwin-arm64.tar.gz"
      sha256 "22cabc19ef5663486a84a37d8d538e8feae82ac0a783d625bce399eb250d76f0"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.4/t3-0.15.4-darwin-arm64.tar.gz"
      sha256 "22cabc19ef5663486a84a37d8d538e8feae82ac0a783d625bce399eb250d76f0"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.4/t3-0.15.4-linux-arm64.tar.gz"
      sha256 "e39af9b2ce725684625b991eeedfea7dca3e33a44483c9be308ebce17f011146"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.4/t3-0.15.4-linux-x64.tar.gz"
      sha256 "5504f5cbe1d4e1a8f2b204b92b03fdf761d9d0ed4bf08d37e4bcbc7c9aff4257"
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
