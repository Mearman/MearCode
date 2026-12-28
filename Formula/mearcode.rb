# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.30.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.30.0/t3-0.30.0-darwin-arm64.tar.gz"
      sha256 "b74f9c7ebb31555c834f8d80b3c8aaf9071cc8166eea63b4b372179641b5d4ef"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.30.0/t3-0.30.0-darwin-arm64.tar.gz"
      sha256 "b74f9c7ebb31555c834f8d80b3c8aaf9071cc8166eea63b4b372179641b5d4ef"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.30.0/t3-0.30.0-linux-arm64.tar.gz"
      sha256 "4d938c4b75c6d5e5889429a9a91051ef183cd29a4adea23d63b55cf16fb2b179"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.30.0/t3-0.30.0-linux-x64.tar.gz"
      sha256 "588785fe971c63168400f59848ceb743dccccb02cb8b2ccdf618ab9981e94840"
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
