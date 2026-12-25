# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.15.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.0/t3-0.15.0-darwin-arm64.tar.gz"
      sha256 "c8075502c531ba86ae67030c0b87d726fed731fa15ac555e7767aa730c614d9e"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.0/t3-0.15.0-darwin-arm64.tar.gz"
      sha256 "c8075502c531ba86ae67030c0b87d726fed731fa15ac555e7767aa730c614d9e"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.0/t3-0.15.0-linux-arm64.tar.gz"
      sha256 "acd5958c132a782b43bee2d104e63bad7e1e5424f4806476d4025257f8f315fd"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.0/t3-0.15.0-linux-x64.tar.gz"
      sha256 "b9d7ce8e62fa12b357a5f462295edda2cfc595159654327368b03d51d26aa458"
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
