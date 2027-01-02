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
      version "0.44.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.4/t3-0.44.4-linux-arm64.tar.gz"
      sha256 "adbbbac2d33648aa5307b6161fabc62af338ae2cbf0ce862fee47efa44bd7ec5"
    end
    on_intel do
      version "0.44.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.4/t3-0.44.4-linux-x64.tar.gz"
      sha256 "fd0f81f3f135f104ffe9ed12538de0d01f033d11fbd937164a66591228b24268"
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
