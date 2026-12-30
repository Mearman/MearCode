# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.38.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.0/t3-0.38.0-darwin-arm64.tar.gz"
      sha256 "cf3fb664cc806e03a1753d339f824864f6af519fa8c63c6abedaf9cb12cd63ae"
    end
    on_intel do
      version "0.38.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.0/t3-0.38.0-darwin-arm64.tar.gz"
      sha256 "cf3fb664cc806e03a1753d339f824864f6af519fa8c63c6abedaf9cb12cd63ae"
    end
  end

  on_linux do
    on_arm do
      version "0.38.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.1/t3-0.38.1-linux-arm64.tar.gz"
      sha256 "f9bd3f9496dff34d16fe8b99e794c60ba9d9b14c868e80eb6a78a9b0557fbeb1"
    end
    on_intel do
      version "0.38.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.1/t3-0.38.1-linux-x64.tar.gz"
      sha256 "9c4bb427f5ff14f14829a73810a6a35b2b95b3e3a36038e920ef682ada5ec042"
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
