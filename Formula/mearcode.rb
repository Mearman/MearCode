# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.25.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.1/t3-0.25.1-darwin-arm64.tar.gz"
      sha256 "3b3e8335f57cc206663d326cb55914e42ea95a0bd4088af1e60c9e4ff835d981"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.1/t3-0.25.1-darwin-arm64.tar.gz"
      sha256 "3b3e8335f57cc206663d326cb55914e42ea95a0bd4088af1e60c9e4ff835d981"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.1/t3-0.25.1-linux-arm64.tar.gz"
      sha256 "ea390dc316fab10147f5aa145ed456377d5df16164bef017f70731c3922dcc91"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.25.1/t3-0.25.1-linux-x64.tar.gz"
      sha256 "af3bf700cd2a80653fa023561cd2dbefc8aa336e6b15401e4bc1eac1761d0ad6"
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
