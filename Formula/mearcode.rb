# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.6.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.6.0/t3-0.6.0-darwin-arm64.tar.gz"
      sha256 "40d4d57a53f0455131660eeee9a6d5155a4bf3efa9a54305d01abeb090aa2a01"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.6.0/t3-0.6.0-darwin-arm64.tar.gz"
      sha256 "40d4d57a53f0455131660eeee9a6d5155a4bf3efa9a54305d01abeb090aa2a01"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.6.0/t3-0.6.0-linux-arm64.tar.gz"
      sha256 "4d8a0eaf837dc794b3f3d7b1bec4bb46e2c36f1712f03c4211feace3210cc040"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.6.0/t3-0.6.0-linux-x64.tar.gz"
      sha256 "ae48fa63a33f4d3d5d8e18d0f6fe0d4ef394a74c28db259cab797cbc296a2d6b"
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
