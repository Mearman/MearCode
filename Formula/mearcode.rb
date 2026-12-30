# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.37.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.37.0/t3-0.37.0-darwin-arm64.tar.gz"
      sha256 "f2b6346f76550b6a9123ca59e1b999c33f24baacdf3cf64f85dc5898577e10ca"
    end
    on_intel do
      version "0.37.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.37.0/t3-0.37.0-darwin-arm64.tar.gz"
      sha256 "f2b6346f76550b6a9123ca59e1b999c33f24baacdf3cf64f85dc5898577e10ca"
    end
  end

  on_linux do
    on_arm do
      version "0.38.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.0/t3-0.38.0-linux-arm64.tar.gz"
      sha256 "15748459c9792aa95abfc8511bbaa4d41cd5bb3c8f99df4ffcd3108fd7fc6d47"
    end
    on_intel do
      version "0.38.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.0/t3-0.38.0-linux-x64.tar.gz"
      sha256 "ec8a323e2eb0e4b31de954a356c6882c3e3b8ce175afea4f9b4fd079d6293534"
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
