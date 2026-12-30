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
      version "0.36.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.36.1/t3-0.36.1-linux-arm64.tar.gz"
      sha256 "41dd04a44fc1f89f5eaa2704fa4729118276a949f384d2fcbe92d6a5e7fe4213"
    end
    on_intel do
      version "0.36.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.36.1/t3-0.36.1-linux-x64.tar.gz"
      sha256 "0c4a88bb51f05f5a19911d6041c1efa9ac50525db2ff7098678e9e01fa8212ac"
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
