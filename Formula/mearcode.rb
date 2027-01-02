# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.42.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.42.1/t3-0.42.1-darwin-arm64.tar.gz"
      sha256 "f2d49ba8a680efc6ea1819920123b667b2bbc37bee76b871ec3fa776eee68d79"
    end
    on_intel do
      version "0.42.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.42.1/t3-0.42.1-darwin-arm64.tar.gz"
      sha256 "f2d49ba8a680efc6ea1819920123b667b2bbc37bee76b871ec3fa776eee68d79"
    end
  end

  on_linux do
    on_arm do
      version "0.43.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.43.0/t3-0.43.0-linux-arm64.tar.gz"
      sha256 "06d19a73ba6f8ff671e05ce5aa8c0b2669533e771f5956123de6470f5a5d2ea5"
    end
    on_intel do
      version "0.43.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.43.0/t3-0.43.0-linux-x64.tar.gz"
      sha256 "3f5ae00d13d106db95970f389b69a06a6f4af3b6c6c3dce228b5558f4b225ae0"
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
