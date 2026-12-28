# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.29.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.29.0/t3-0.29.0-darwin-arm64.tar.gz"
      sha256 "cb005014efb6d7149f3ceb94d51e39e4c86c6cef77c690c023dbecbea50544ae"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.29.0/t3-0.29.0-darwin-arm64.tar.gz"
      sha256 "cb005014efb6d7149f3ceb94d51e39e4c86c6cef77c690c023dbecbea50544ae"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.29.0/t3-0.29.0-linux-arm64.tar.gz"
      sha256 "ce76a5e01cfb837d1b787c4db1c158823d09dc22b3ed902732a091c475251492"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.29.0/t3-0.29.0-linux-x64.tar.gz"
      sha256 "0a1ba27330c28b209763e8d64a4d74324161e8a15cbc274ffa06449f950ab2c0"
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
