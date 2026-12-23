# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.8.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.8.0/t3-0.8.0-darwin-arm64.tar.gz"
      sha256 "66ca37313b8765244d62fb79128b402d4f761fa0f75f29399c3f11aa9e93b7a4"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.8.0/t3-0.8.0-darwin-arm64.tar.gz"
      sha256 "66ca37313b8765244d62fb79128b402d4f761fa0f75f29399c3f11aa9e93b7a4"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.8.0/t3-0.8.0-linux-arm64.tar.gz"
      sha256 "c26148051d82082943fe412e132c03737363a78559816ec047a065a4bde96d8c"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.8.0/t3-0.8.0-linux-x64.tar.gz"
      sha256 "19cd572e77805529c88b4be204b0b58dbf8c1496ccb2cb540b3e62ba544a7759"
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
