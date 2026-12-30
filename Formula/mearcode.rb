# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.34.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.34.0/t3-0.34.0-darwin-arm64.tar.gz"
      sha256 "f6a492bff39f681602bc337d94fde087acfb333fa1b93d0fd060c03b5829f738"
    end
    on_intel do
      version "0.34.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.34.0/t3-0.34.0-darwin-arm64.tar.gz"
      sha256 "f6a492bff39f681602bc337d94fde087acfb333fa1b93d0fd060c03b5829f738"
    end
  end

  on_linux do
    on_arm do
      version "0.36.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.36.2/t3-0.36.2-linux-arm64.tar.gz"
      sha256 "8bf546ce97877cde32d29255ea395d9eb340231814f5e3e976b4ed0afde2c13b"
    end
    on_intel do
      version "0.36.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.36.2/t3-0.36.2-linux-x64.tar.gz"
      sha256 "aafed9eb74c2c511616cac94df7178b78e5c0e0a5179c3ba40cc34d6d7f7aa58"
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
