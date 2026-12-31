# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.39.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.39.0/t3-0.39.0-darwin-arm64.tar.gz"
      sha256 "c144235f52f18fadcc2ac6649d36c5d7a5fde9128574bec5df8528fa3b872dff"
    end
    on_intel do
      version "0.39.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.39.0/t3-0.39.0-darwin-arm64.tar.gz"
      sha256 "c144235f52f18fadcc2ac6649d36c5d7a5fde9128574bec5df8528fa3b872dff"
    end
  end

  on_linux do
    on_arm do
      version "0.39.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.39.0/t3-0.39.0-linux-arm64.tar.gz"
      sha256 "6b216bb490cf17d4070b38cbd93c68028e26fd8a920d260d5eba1dfe2c65cdca"
    end
    on_intel do
      version "0.39.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.39.0/t3-0.39.0-linux-x64.tar.gz"
      sha256 "3269dc8463f1a77303a94c7963260bcbcd43d7914447867764d646f88dfa20eb"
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
