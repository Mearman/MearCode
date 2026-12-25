# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.16.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.1/t3-0.16.1-darwin-arm64.tar.gz"
      sha256 "843921d76ba0b2b53f88a310811eced3cabae64119c62583433ce393afd2231d"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.1/t3-0.16.1-darwin-arm64.tar.gz"
      sha256 "843921d76ba0b2b53f88a310811eced3cabae64119c62583433ce393afd2231d"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.1/t3-0.16.1-linux-arm64.tar.gz"
      sha256 "f2ca1d446ced31057ed0cacd84f0ab85f007c1a07e62cb4549a8d4b8dbe9bdcb"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.16.1/t3-0.16.1-linux-x64.tar.gz"
      sha256 "833338196ad5a6118fab4ef889232648a8ec8acd682ccb2f272cf44ef35c909e"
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
