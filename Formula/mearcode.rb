# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.31.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.31.0/t3-0.31.0-darwin-arm64.tar.gz"
      sha256 "e69a501e8dd68d70656f8f2a7cf063aea4ff1b1a982e64a0d1fefba6d2ccebdb"
    end
    on_intel do
      version "0.31.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.31.0/t3-0.31.0-darwin-arm64.tar.gz"
      sha256 "e69a501e8dd68d70656f8f2a7cf063aea4ff1b1a982e64a0d1fefba6d2ccebdb"
    end
  end

  on_linux do
    on_arm do
      version "0.32.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.32.0/t3-0.32.0-linux-arm64.tar.gz"
      sha256 "7648d7e11f70309e69c75f4ba85253adb662516ff53e8d7e72a59cb2834c8912"
    end
    on_intel do
      version "0.32.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.32.0/t3-0.32.0-linux-x64.tar.gz"
      sha256 "0f1df28e490ffd5347b0190bad897f4bee8f6c4773d93ed3b83402991aea9a46"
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
