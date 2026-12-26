# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.18.3"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.3/t3-0.18.3-darwin-arm64.tar.gz"
      sha256 "5628022c495708023caae5470da9567c322bdbc5239ececefdb49c89766323d8"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.3/t3-0.18.3-darwin-arm64.tar.gz"
      sha256 "5628022c495708023caae5470da9567c322bdbc5239ececefdb49c89766323d8"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.3/t3-0.18.3-linux-arm64.tar.gz"
      sha256 "0e742cdca139d2adf570f27b11eb8b32dab3a5a825adb881999f3c89b0869c0a"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.18.3/t3-0.18.3-linux-x64.tar.gz"
      sha256 "7ef45ef940cc54e3159e8ece4dbc4a190f74b29dad54b83c2ec90b3649b02e2b"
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
