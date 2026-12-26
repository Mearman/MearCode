# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.18.2"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.2/t3-0.18.2-darwin-arm64.tar.gz"
      sha256 "f19b57827500716d5a464310cca5ecf93941651b215885702d9df2dbfba68e90"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.2/t3-0.18.2-darwin-arm64.tar.gz"
      sha256 "f19b57827500716d5a464310cca5ecf93941651b215885702d9df2dbfba68e90"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.2/t3-0.18.2-linux-arm64.tar.gz"
      sha256 "b3e1f5eb9d4695773ba6140170d51df00c8f646c7e49d199f9ecbb279167341d"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.2/t3-0.18.2-linux-x64.tar.gz"
      sha256 "debe3397c7035e5a0076c9d120de3cef1987a8c6ac308eb1049c06252889a13b"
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
