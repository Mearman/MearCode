# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.4/t3-0.44.4-darwin-arm64.tar.gz"
      sha256 "9fb157cd717f9708933fd552f4d16afe1efc6cda4a5a97b5206b69fd08237f06"
    end
    on_intel do
      version "0.44.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.4/t3-0.44.4-darwin-arm64.tar.gz"
      sha256 "9fb157cd717f9708933fd552f4d16afe1efc6cda4a5a97b5206b69fd08237f06"
    end
  end

  on_linux do
    on_arm do
      version "0.44.6"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.6/t3-0.44.6-linux-arm64.tar.gz"
      sha256 "7ab89248b9cc25b5979c72d2e893360d48c4af53e8f346b3f985dfffdf0ece55"
    end
    on_intel do
      version "0.44.6"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.6/t3-0.44.6-linux-x64.tar.gz"
      sha256 "6e9d330cce317c2c5ccf7cd2ab11d88cd8492aa8e9196f2687f6c99a7a9d2f4c"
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
