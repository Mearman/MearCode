# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.17.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.1/t3-0.17.1-darwin-arm64.tar.gz"
      sha256 "0967abc33d720a5c5070db9a3aa6d7df5d82e8f74177138058b0103d3eb6941c"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.1/t3-0.17.1-darwin-arm64.tar.gz"
      sha256 "0967abc33d720a5c5070db9a3aa6d7df5d82e8f74177138058b0103d3eb6941c"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.1/t3-0.17.1-linux-arm64.tar.gz"
      sha256 "aed3c557f5e12664e488b1667c5942120080f53d327a6048a2ae82a17959ed36"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.1/t3-0.17.1-linux-x64.tar.gz"
      sha256 "458f70b0eebabd28b51e1ab194f7ce7076a92be842411845a7787cdfa41ab94f"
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
