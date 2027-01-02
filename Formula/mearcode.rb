# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.5"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.5/t3-0.44.5-darwin-arm64.tar.gz"
      sha256 "c48a63052e5b82caf2cfd4494c84400211adc17a2069aaaa4d2096731daee957"
    end
    on_intel do
      version "0.44.5"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.5/t3-0.44.5-darwin-arm64.tar.gz"
      sha256 "c48a63052e5b82caf2cfd4494c84400211adc17a2069aaaa4d2096731daee957"
    end
  end

  on_linux do
    on_arm do
      version "0.44.8"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.8/t3-0.44.8-linux-arm64.tar.gz"
      sha256 "bba1f5168e1ff3cced337889326129760d5c005e4d48664c31fe6e70e19b5a32"
    end
    on_intel do
      version "0.44.8"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.8/t3-0.44.8-linux-x64.tar.gz"
      sha256 "17403b0042ef6d12eef9b05c12e25213f19b2a6fe7b89735cb9a34bbe6f6780d"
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
