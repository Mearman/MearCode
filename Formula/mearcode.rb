# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.26.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.26.0/t3-0.26.0-darwin-arm64.tar.gz"
      sha256 "daabc715b1cbc3cd6eff8068105f8d6f9fbac7be7c67ab74af899a9f496e9bc2"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.26.0/t3-0.26.0-darwin-arm64.tar.gz"
      sha256 "daabc715b1cbc3cd6eff8068105f8d6f9fbac7be7c67ab74af899a9f496e9bc2"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.26.0/t3-0.26.0-linux-arm64.tar.gz"
      sha256 "5be7d33aa44779f8fe9461961b00a7a8a7fe22c24562cf8ce4cd0d94c0444af7"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.26.0/t3-0.26.0-linux-x64.tar.gz"
      sha256 "3196bccd157b6d48b4b6fad99d37fe3fa9369c050dcce17d5f46d26a9ce8c988"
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
