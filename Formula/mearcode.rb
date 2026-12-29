# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.33.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.33.0/t3-0.33.0-darwin-arm64.tar.gz"
      sha256 "e56a59224b2804c72bf3298552e18d1a9ea436141473071661cb30b02f15d9e5"
    end
    on_intel do
      version "0.33.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.33.0/t3-0.33.0-darwin-arm64.tar.gz"
      sha256 "e56a59224b2804c72bf3298552e18d1a9ea436141473071661cb30b02f15d9e5"
    end
  end

  on_linux do
    on_arm do
      version "0.34.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.34.0/t3-0.34.0-linux-arm64.tar.gz"
      sha256 "c4dded14cd3830fb9fc518315bda0217e03b4d66b0695b2bb70663f85eaca6a4"
    end
    on_intel do
      version "0.34.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.34.0/t3-0.34.0-linux-x64.tar.gz"
      sha256 "6715bdeee68d5e81c9651e71838e0155ba829a76fb02dd352f0e8c15615ecdc4"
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
