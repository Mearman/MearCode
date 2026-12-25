# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.16.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.0/t3-0.16.0-darwin-arm64.tar.gz"
      sha256 "457aae6b74274a6cb5cb4c2423e41c19626932a1c6da8f69bbc03b896cd1e2a7"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.0/t3-0.16.0-darwin-arm64.tar.gz"
      sha256 "457aae6b74274a6cb5cb4c2423e41c19626932a1c6da8f69bbc03b896cd1e2a7"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.0/t3-0.16.0-linux-arm64.tar.gz"
      sha256 "51ce40f7a199699de410e0dfb1b0c9f84367bd22244a35a291f15f61f42c0562"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.0/t3-0.16.0-linux-x64.tar.gz"
      sha256 "2c4d1643d8bae2665d35a05e91ab7bd6b7a5b427696eb4ee31e30876dcfafdc8"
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
