# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.7.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.7.0/t3-0.7.0-darwin-arm64.tar.gz"
      sha256 "751d65775ebbad1024fe7e59d4fc9812fa979ef17b98e72023477c19e8bb66dc"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.7.0/t3-0.7.0-darwin-arm64.tar.gz"
      sha256 "751d65775ebbad1024fe7e59d4fc9812fa979ef17b98e72023477c19e8bb66dc"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.7.0/t3-0.7.0-linux-arm64.tar.gz"
      sha256 "771b26d83f8c6ede427f03fc29cfd0a7841be9feefb614862e62561bbb268d17"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.7.0/t3-0.7.0-linux-x64.tar.gz"
      sha256 "d20b7d226962382ad565611cee61b73cf16b6d2210c2f6689789208c99e27437"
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
