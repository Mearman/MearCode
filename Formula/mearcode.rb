# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.24.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.1/t3-0.24.1-darwin-arm64.tar.gz"
      sha256 "0ed306a2fede857a9104a5e3439d713a6a97931dee4165dbcc8529787e039012"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.1/t3-0.24.1-darwin-arm64.tar.gz"
      sha256 "0ed306a2fede857a9104a5e3439d713a6a97931dee4165dbcc8529787e039012"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.1/t3-0.24.1-linux-arm64.tar.gz"
      sha256 "57905613b09cdafee4b91a4cb85f43d0ba891a0a6229271cedfdbf2c0cf517b4"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.1/t3-0.24.1-linux-x64.tar.gz"
      sha256 "df47df415472f961deeacbf2b7c00af83c745097754596c100f8daaf7ad6520e"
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
