# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.39.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.39.1/t3-0.39.1-darwin-arm64.tar.gz"
      sha256 "1139158db7d0bf6662b89665861317b6889d0d6d7802bb620928228b946f6e9e"
    end
    on_intel do
      version "0.39.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.39.1/t3-0.39.1-darwin-arm64.tar.gz"
      sha256 "1139158db7d0bf6662b89665861317b6889d0d6d7802bb620928228b946f6e9e"
    end
  end

  on_linux do
    on_arm do
      version "0.40.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.40.1/t3-0.40.1-linux-arm64.tar.gz"
      sha256 "2b9521d38f1ef41575a5836534552e1d44f4dbcbe13454dd149b99b186642041"
    end
    on_intel do
      version "0.40.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.40.1/t3-0.40.1-linux-x64.tar.gz"
      sha256 "fc7711368231b0c37f22b0e75e8ed5f4a09fb9a11ef8877e5c67848497859972"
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
