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
      version "0.36.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.36.0/t3-0.36.0-linux-arm64.tar.gz"
      sha256 "6300283e817d667ea243301a65ba35ca38abd4a757860f359aac5dd60ca949f4"
    end
    on_intel do
      version "0.36.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.36.0/t3-0.36.0-linux-x64.tar.gz"
      sha256 "3ec933206d113aadeee0b4a7fdd7e3f755db67d2883786a531c0c596a9486cbc"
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
