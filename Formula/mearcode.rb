# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.9.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.0/t3-0.9.0-darwin-arm64.tar.gz"
      sha256 "b3361bd17d08a1f40d9d0309580294bf1f470a1f6f9dfffeb011af6c5a7671d0"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.0/t3-0.9.0-darwin-arm64.tar.gz"
      sha256 "b3361bd17d08a1f40d9d0309580294bf1f470a1f6f9dfffeb011af6c5a7671d0"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.0/t3-0.9.0-linux-arm64.tar.gz"
      sha256 "67cf51ac2f26f4654d9dd0124e5a3c01caceecb4cd8fc41191954f56ab438ae4"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.0/t3-0.9.0-linux-x64.tar.gz"
      sha256 "2d1c1567554bd7406909cecc39c2b3d46a422f33604f748c662fb51b079597db"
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
