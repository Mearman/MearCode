# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.9.2"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.2/t3-0.9.2-darwin-arm64.tar.gz"
      sha256 "8089b7d0216db40a9bc008b12541bb21395c149197b3ec9ed578cd9058fd8216"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.2/t3-0.9.2-darwin-arm64.tar.gz"
      sha256 "8089b7d0216db40a9bc008b12541bb21395c149197b3ec9ed578cd9058fd8216"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.2/t3-0.9.2-linux-arm64.tar.gz"
      sha256 "69aeab552f8e5ac21929141629ab1aace2b2e91b90eb6162f02ecdc9af3ecc79"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.2/t3-0.9.2-linux-x64.tar.gz"
      sha256 "61c5ca39fb0e3a324355c7bd8d78e15aedbbf0433302171e5bf5a8493740be51"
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
