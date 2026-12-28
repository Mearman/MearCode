# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.27.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.0/t3-0.27.0-darwin-arm64.tar.gz"
      sha256 "5a688146550b008c20cddcddc5438fc902642c7315074e9cadcbdb881ad3e3b4"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.0/t3-0.27.0-darwin-arm64.tar.gz"
      sha256 "5a688146550b008c20cddcddc5438fc902642c7315074e9cadcbdb881ad3e3b4"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.0/t3-0.27.0-linux-arm64.tar.gz"
      sha256 "26f8ad18ecd4c03f3334c0c2ede799d5b2b30a49d19395a1df2ba97be329994d"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.27.0/t3-0.27.0-linux-x64.tar.gz"
      sha256 "6c17d41127efd2f597e4822d1f82bfac0a51e8118deb16b93d6ce0472140f349"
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
