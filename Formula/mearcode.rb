# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.6"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.6/t3-0.44.6-darwin-arm64.tar.gz"
      sha256 "9bda0b8500640475868cd8342744d37bc5efe407a6e02f8c331715b2f4ff1657"
    end
    on_intel do
      version "0.44.6"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.6/t3-0.44.6-darwin-arm64.tar.gz"
      sha256 "9bda0b8500640475868cd8342744d37bc5efe407a6e02f8c331715b2f4ff1657"
    end
  end

  on_linux do
    on_arm do
      version "0.44.9"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.9/t3-0.44.9-linux-arm64.tar.gz"
      sha256 "0f138fbcf44be9afde01c75c81d153c69403a3f0f9270496fb0cb25095a7576b"
    end
    on_intel do
      version "0.44.9"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.9/t3-0.44.9-linux-x64.tar.gz"
      sha256 "da1d1b12efdf143c507875d5bf3a681576061de5837da44a4cdfd913796d2c15"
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
