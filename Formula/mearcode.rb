# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.3.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.3.0/t3-0.3.0-darwin-arm64.tar.gz"
      sha256 "eb7b71f0a7718b99fb68d219193cf60e95551eb59ce5d2d17bd2a3f97e80320b"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.3.0/t3-0.3.0-darwin-arm64.tar.gz"
      sha256 "eb7b71f0a7718b99fb68d219193cf60e95551eb59ce5d2d17bd2a3f97e80320b"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.3.0/t3-0.3.0-linux-arm64.tar.gz"
      sha256 "593c599d0347a5671425b0b08e24b4eb182f3cdc7de027d7b80e62904a7cf24b"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.3.0/t3-0.3.0-linux-x64.tar.gz"
      sha256 "072c7f0f587fed0f7797e6f9bb9e25065ee28ffd89c07416363492437f417694"
    end
  end

  def install
    libexec.install Dir["*"]
    # By absolute path, not a symlink: t3 looks for its helpers beside the path it was run as.
    bin.write_exec_script libexec/"t3"
  end

  def caveats
    <<~TEXT
      MearCode is an unofficial fork based on the T3 Code source code, not affiliated with, endorsed by or maintained by T3 Tools, Inc.
      The command is t3. Update it with brew upgrade, not t3 update.
    TEXT
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/t3 --version")
  end
end
