# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.2/t3-0.44.2-darwin-arm64.tar.gz"
      sha256 "e2c21b8b45527f866e2b966aa19dd4303ae14d8f186f47d20464314284d62c2d"
    end
    on_intel do
      version "0.44.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.2/t3-0.44.2-darwin-arm64.tar.gz"
      sha256 "e2c21b8b45527f866e2b966aa19dd4303ae14d8f186f47d20464314284d62c2d"
    end
  end

  on_linux do
    on_arm do
      version "0.44.3"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.3/t3-0.44.3-linux-arm64.tar.gz"
      sha256 "bbf276252315b9a2b02e5ee7db410f28824eb45053fde5ea27f3a054ec5e9c40"
    end
    on_intel do
      version "0.44.3"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.3/t3-0.44.3-linux-x64.tar.gz"
      sha256 "4a9cfdeb6fc15ed17eef211691ea82fbfa5c5a6d00bd605fd232bcc95aaac441"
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
