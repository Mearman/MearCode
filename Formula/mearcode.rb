# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.0/t3-0.44.0-darwin-arm64.tar.gz"
      sha256 "5acb708bdb1e81a927e760c7a8e2888513aa3a2d6ede5a37196fd0ad26a17b16"
    end
    on_intel do
      version "0.44.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.0/t3-0.44.0-darwin-arm64.tar.gz"
      sha256 "5acb708bdb1e81a927e760c7a8e2888513aa3a2d6ede5a37196fd0ad26a17b16"
    end
  end

  on_linux do
    on_arm do
      version "0.44.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.0/t3-0.44.0-linux-arm64.tar.gz"
      sha256 "6438b240a11da8c76f3402467fd03dec11871a982feaaecff9ef4692c511a57f"
    end
    on_intel do
      version "0.44.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.0/t3-0.44.0-linux-x64.tar.gz"
      sha256 "aedced38538fb8489436b0e4b4d858233b0c6823f4910383ab16779e0d881f81"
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
