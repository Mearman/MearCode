# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.15.3"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.3/t3-0.15.3-darwin-arm64.tar.gz"
      sha256 "0604398e40a0ad061801239c3e518cf4c2697410969bcab7be493be70a47a1f1"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.3/t3-0.15.3-darwin-arm64.tar.gz"
      sha256 "0604398e40a0ad061801239c3e518cf4c2697410969bcab7be493be70a47a1f1"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.3/t3-0.15.3-linux-arm64.tar.gz"
      sha256 "a72ca492459a14ce67f35f0064b744cbf39eb15ef00899d30241f5a1c8cf231c"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.15.3/t3-0.15.3-linux-x64.tar.gz"
      sha256 "322f2869e985130b8e138ef715452080e12bc2c2984a92e0c7ac16efc8b2995c"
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
