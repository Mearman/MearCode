# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.22.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.0/t3-0.22.0-darwin-arm64.tar.gz"
      sha256 "1d6cbd1d560fc9ee9116ea5f393b68aeb03c191e459dc0ad12741338025c5202"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.0/t3-0.22.0-darwin-arm64.tar.gz"
      sha256 "1d6cbd1d560fc9ee9116ea5f393b68aeb03c191e459dc0ad12741338025c5202"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.0/t3-0.22.0-linux-arm64.tar.gz"
      sha256 "a6bf22fbcdd385c90acfd58e149ebfd1baeb90c8390aaa1d8789cf54d6aeae14"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.0/t3-0.22.0-linux-x64.tar.gz"
      sha256 "7b278323a12fc706062adda6b04a20ed8e4094d46c3ba50e497aca5159fcbd78"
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
