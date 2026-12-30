# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.38.3"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.3/t3-0.38.3-darwin-arm64.tar.gz"
      sha256 "d48fbd2306c1192d339fcdc1e3240756871f3f4c482f4870bb365a0ad1e1be5c"
    end
    on_intel do
      version "0.38.3"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.3/t3-0.38.3-darwin-arm64.tar.gz"
      sha256 "d48fbd2306c1192d339fcdc1e3240756871f3f4c482f4870bb365a0ad1e1be5c"
    end
  end

  on_linux do
    on_arm do
      version "0.38.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.4/t3-0.38.4-linux-arm64.tar.gz"
      sha256 "037fb00ae9b4f88272ee4aa241ecfb2719360ae275852ce29e0d9fbbdd5a8608"
    end
    on_intel do
      version "0.38.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.38.4/t3-0.38.4-linux-x64.tar.gz"
      sha256 "dbfc96dd6394c58e13d9ee05ce71a62276bf5a970c7ee103849c5c289ebfa444"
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
