# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.15.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.1/t3-0.15.1-darwin-arm64.tar.gz"
      sha256 "593b71427cab68f27676e34060acd3cafde50cd338652ab9bb8e843e0faf5ff1"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.1/t3-0.15.1-darwin-arm64.tar.gz"
      sha256 "593b71427cab68f27676e34060acd3cafde50cd338652ab9bb8e843e0faf5ff1"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.1/t3-0.15.1-linux-arm64.tar.gz"
      sha256 "784c246f71f02557abb80a4c7e22d46ab74f579184ef4968b703b08793a5ee77"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.1/t3-0.15.1-linux-x64.tar.gz"
      sha256 "805c17d8da8cad740375bedd0755e20fc2134a23f28d7d8788d1b03fcd32ef8d"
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
