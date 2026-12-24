# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.9.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.1/t3-0.9.1-darwin-arm64.tar.gz"
      sha256 "3914f087e67d077f02af0e5363bd4039a26a1d8da36162706a664d549554d286"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.1/t3-0.9.1-darwin-arm64.tar.gz"
      sha256 "3914f087e67d077f02af0e5363bd4039a26a1d8da36162706a664d549554d286"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.1/t3-0.9.1-linux-arm64.tar.gz"
      sha256 "d9658a396b0faf596ed902681992ddaaf2880dff0a1d045f2000782819f0696b"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.9.1/t3-0.9.1-linux-x64.tar.gz"
      sha256 "2f2d6c9d2e0f4442822b0096715a31e14cf3371bdbe2ecb1e083172558f0bb5d"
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
