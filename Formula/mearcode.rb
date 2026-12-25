# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.15.2"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.2/t3-0.15.2-darwin-arm64.tar.gz"
      sha256 "7bdd540da5bb09d9683bd905b5ae21e621c4b2a08ca0f6c157eb8db4628fffaa"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.2/t3-0.15.2-darwin-arm64.tar.gz"
      sha256 "7bdd540da5bb09d9683bd905b5ae21e621c4b2a08ca0f6c157eb8db4628fffaa"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.2/t3-0.15.2-linux-arm64.tar.gz"
      sha256 "4276a89be080be234ed37eabb4d7bf3bfe63149436c801ac78dc52931e8287c3"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.2/t3-0.15.2-linux-x64.tar.gz"
      sha256 "75957e366ee6bf31af5e9a58439beb75151c50c8b68945e2fddce95d88c888ff"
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
