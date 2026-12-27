# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.25.2"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.2/t3-0.25.2-darwin-arm64.tar.gz"
      sha256 "c1805c3476eb6a4f5c99b138d886d0f4367bdb0aee408f2aba3cee011138a1a5"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.2/t3-0.25.2-darwin-arm64.tar.gz"
      sha256 "c1805c3476eb6a4f5c99b138d886d0f4367bdb0aee408f2aba3cee011138a1a5"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.2/t3-0.25.2-linux-arm64.tar.gz"
      sha256 "f1b39ee468238d73a390c037fa24aad113f8ab5bc327ef976ddf5ee87007a66e"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.2/t3-0.25.2-linux-x64.tar.gz"
      sha256 "0c6118d3c39f9a73d9fa1c13c4d7772a07763973b44a6352c47965602f74f359"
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
