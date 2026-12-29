# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.32.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.32.0/t3-0.32.0-darwin-arm64.tar.gz"
      sha256 "8995bbc9225e57e0050afa29cd9f085dbc8c3e43e6b4316e5913372d6aee53f5"
    end
    on_intel do
      version "0.32.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.32.0/t3-0.32.0-darwin-arm64.tar.gz"
      sha256 "8995bbc9225e57e0050afa29cd9f085dbc8c3e43e6b4316e5913372d6aee53f5"
    end
  end

  on_linux do
    on_arm do
      version "0.33.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.33.0/t3-0.33.0-linux-arm64.tar.gz"
      sha256 "7acf001aa355c48568217864a80c108831b6f08b03af1a8aad4c2ebbf690ae38"
    end
    on_intel do
      version "0.33.0"
      url "https://github.com/Mearman/MearCode/releases/download/v0.33.0/t3-0.33.0-linux-x64.tar.gz"
      sha256 "88036860ea6602e7236ca0e3a046aef47070af4890da788b0fc6ac3648f60686"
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
