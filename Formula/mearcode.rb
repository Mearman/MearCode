# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.41.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.41.0/t3-0.41.0-darwin-arm64.tar.gz"
      sha256 "c9f63147eefef1d2b2893485b34e5ab9a66a29ee04cc3b1d36fe01111b6428d2"
    end
    on_intel do
      version "0.41.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.41.0/t3-0.41.0-darwin-arm64.tar.gz"
      sha256 "c9f63147eefef1d2b2893485b34e5ab9a66a29ee04cc3b1d36fe01111b6428d2"
    end
  end

  on_linux do
    on_arm do
      version "0.41.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.41.0/t3-0.41.0-linux-arm64.tar.gz"
      sha256 "45c059df2a3f4c1c50e0a2b8fbf0ca5da90780523e52baeea4b0b507002b8ca9"
    end
    on_intel do
      version "0.41.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.41.0/t3-0.41.0-linux-x64.tar.gz"
      sha256 "4eaed5ecddc6238bb119a3ab17892b70eadd10f5737e11f7484e926447456b2b"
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
