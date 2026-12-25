# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.14.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.14.0/t3-0.14.0-darwin-arm64.tar.gz"
      sha256 "3e4ac218b7ab6e9b2b65e6521abdb6e385186f3b4ce2c046103124eded3f15a7"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.14.0/t3-0.14.0-darwin-arm64.tar.gz"
      sha256 "3e4ac218b7ab6e9b2b65e6521abdb6e385186f3b4ce2c046103124eded3f15a7"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.14.0/t3-0.14.0-linux-arm64.tar.gz"
      sha256 "5e02aad01cd0f136433e9f2828fb5dbc6d09f0f554804e014cacd79387f93894"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.14.0/t3-0.14.0-linux-x64.tar.gz"
      sha256 "d98c0e50e373e24326b115995a5307efbe0d3c29372df2080798230ab2b2a63d"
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
