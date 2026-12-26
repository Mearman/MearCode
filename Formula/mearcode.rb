# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.23.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.23.0/t3-0.23.0-darwin-arm64.tar.gz"
      sha256 "4570dbca102a65a3e072370a185cfffa7f44525d884b383c22cf8153ab4a33b1"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.23.0/t3-0.23.0-darwin-arm64.tar.gz"
      sha256 "4570dbca102a65a3e072370a185cfffa7f44525d884b383c22cf8153ab4a33b1"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.23.0/t3-0.23.0-linux-arm64.tar.gz"
      sha256 "866f055d7c2e7e5999773e1a25184c69a509d8a7fd561d0c0f30ca4d7526c224"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.23.0/t3-0.23.0-linux-x64.tar.gz"
      sha256 "200c5a2c31015542d9ee40406ebc8ad44466d276364242e4451b3d07005cd19d"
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
