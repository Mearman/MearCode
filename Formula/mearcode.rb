# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.5.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.5.0/t3-0.5.0-darwin-arm64.tar.gz"
      sha256 "610d40aaad44975e4ff8df0504b224395d847859a21ca123bb91c54b9dd2f038"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.5.0/t3-0.5.0-darwin-arm64.tar.gz"
      sha256 "610d40aaad44975e4ff8df0504b224395d847859a21ca123bb91c54b9dd2f038"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.5.0/t3-0.5.0-linux-arm64.tar.gz"
      sha256 "fda599b2398ebc2a4538781f25d29e2cffabd7d178461a989e274825ffdc316a"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.5.0/t3-0.5.0-linux-x64.tar.gz"
      sha256 "ed73bd9e56ba050a69b41ef5160ecf3778e77e919260f96f335b18e7f9cfdc9a"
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
