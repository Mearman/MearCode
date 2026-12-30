# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.35.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.35.0/t3-0.35.0-darwin-arm64.tar.gz"
      sha256 "c4b4c29a4a9f3508f22b5996efb3b8d7ad2f6db5a06c7d6f5f476bfba5eda71b"
    end
    on_intel do
      version "0.35.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.35.0/t3-0.35.0-darwin-arm64.tar.gz"
      sha256 "c4b4c29a4a9f3508f22b5996efb3b8d7ad2f6db5a06c7d6f5f476bfba5eda71b"
    end
  end

  on_linux do
    on_arm do
      version "0.37.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.37.0/t3-0.37.0-linux-arm64.tar.gz"
      sha256 "bc9b0004ec6e5b61101166153ba22107474538190c02dd4624e104022bb73dc2"
    end
    on_intel do
      version "0.37.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.37.0/t3-0.37.0-linux-x64.tar.gz"
      sha256 "ef946e0a07acb65a9f56cd23938f3e741a0ba1b9ea5f65a9e69affc466eb4013"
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
