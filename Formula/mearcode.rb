# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.27.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.1/t3-0.27.1-darwin-arm64.tar.gz"
      sha256 "eb5fb1b4d94363d2362283c4969d50ad5a81a34858412abe26b3203ffce8fbbb"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.1/t3-0.27.1-darwin-arm64.tar.gz"
      sha256 "eb5fb1b4d94363d2362283c4969d50ad5a81a34858412abe26b3203ffce8fbbb"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.1/t3-0.27.1-linux-arm64.tar.gz"
      sha256 "9a7aacd8b645587f59e276b9965edb94c85d5261a787d8587f5ed1faa3324caf"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.1/t3-0.27.1-linux-x64.tar.gz"
      sha256 "c98f827720e2c41b4e0bbf545bd7dbcf5842661394fc5a6c1ed281c8a3da1e14"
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
