# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.20.2"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.2/t3-0.20.2-darwin-arm64.tar.gz"
      sha256 "d92a0e8255d0103dde532d4263496387d20e0b1dd9899b7edba18d96a31a92b5"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.2/t3-0.20.2-darwin-arm64.tar.gz"
      sha256 "d92a0e8255d0103dde532d4263496387d20e0b1dd9899b7edba18d96a31a92b5"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.2/t3-0.20.2-linux-arm64.tar.gz"
      sha256 "d2baec9ca30fd96dc786cc0fe213fab2757264ec0db7b94b5975904fcf16b5a0"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.20.2/t3-0.20.2-linux-x64.tar.gz"
      sha256 "85ddfe9c6d9ff333b12d97bd73a3ddfc546b6e6563430697d0c1ee23f9c699e6"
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
