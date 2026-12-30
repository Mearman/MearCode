# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.38.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.1/t3-0.38.1-darwin-arm64.tar.gz"
      sha256 "8ee0ea17ee931bfb99c8a383b79e6abeb99be80da4a10069fb003865d1d1c0c7"
    end
    on_intel do
      version "0.38.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.1/t3-0.38.1-darwin-arm64.tar.gz"
      sha256 "8ee0ea17ee931bfb99c8a383b79e6abeb99be80da4a10069fb003865d1d1c0c7"
    end
  end

  on_linux do
    on_arm do
      version "0.38.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.2/t3-0.38.2-linux-arm64.tar.gz"
      sha256 "c512ddb9313b0a0fb4057e241a2d35f964d2a16263a1f5dc929f4f1d4498674a"
    end
    on_intel do
      version "0.38.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.2/t3-0.38.2-linux-x64.tar.gz"
      sha256 "55624203b670c5e838026ab91f6168be5f07de95c5c445588856c59d537dc66e"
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
