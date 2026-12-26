# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.18.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.0/t3-0.18.0-darwin-arm64.tar.gz"
      sha256 "dad7fe5de759400cf441f1760006ab9db96f7ddad466189e5ec498d3846e01d3"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.0/t3-0.18.0-darwin-arm64.tar.gz"
      sha256 "dad7fe5de759400cf441f1760006ab9db96f7ddad466189e5ec498d3846e01d3"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.0/t3-0.18.0-linux-arm64.tar.gz"
      sha256 "13cabcfeff2e8bb6ce67a9927b387530134dc5aaec1342bced0db98e5a10c0b9"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.0/t3-0.18.0-linux-x64.tar.gz"
      sha256 "272cfb97d6c56732642431f58d6112db875f0a2f8c4685f3c2d4d49abce0d83e"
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
