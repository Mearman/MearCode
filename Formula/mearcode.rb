# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.18.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.1/t3-0.18.1-darwin-arm64.tar.gz"
      sha256 "3ddd1550b1962c2031a28af4af76f7415abb9eef29407203b7fbb10b8b7a9b5f"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.1/t3-0.18.1-darwin-arm64.tar.gz"
      sha256 "3ddd1550b1962c2031a28af4af76f7415abb9eef29407203b7fbb10b8b7a9b5f"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.1/t3-0.18.1-linux-arm64.tar.gz"
      sha256 "f594a992688954768d82ed1e98959841d9d86e2a18201c88c6afc0c3dba2ccc9"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.1/t3-0.18.1-linux-x64.tar.gz"
      sha256 "b2f63a7bbe0e1328a200e1e6f185326539eaf9a5d7a6094f05df767e5a78f1c5"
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
