# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.10.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.10.0/t3-0.10.0-darwin-arm64.tar.gz"
      sha256 "605d4b135a18d38d1561211c4f365a22ac42f66eb0e2cc2cef0a885dbbf95cbe"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.10.0/t3-0.10.0-darwin-arm64.tar.gz"
      sha256 "605d4b135a18d38d1561211c4f365a22ac42f66eb0e2cc2cef0a885dbbf95cbe"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.10.0/t3-0.10.0-linux-arm64.tar.gz"
      sha256 "c4f60316c5007db2196051ea2e76866423d8ee38bc4c6ce23875f368d40d8007"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.10.0/t3-0.10.0-linux-x64.tar.gz"
      sha256 "0814a0e5cb2371453ac6829d08e2e1a5fd4385300fa004d7efc1ab500138a3d5"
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
