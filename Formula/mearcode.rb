# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.2.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.0/t3-0.2.0-darwin-arm64.tar.gz"
      sha256 "fd3381ec4cddd6c33fdc44f655a63ee37f85103983cb7edeea5dc4fdce95e4a0"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.0/t3-0.2.0-darwin-arm64.tar.gz"
      sha256 "fd3381ec4cddd6c33fdc44f655a63ee37f85103983cb7edeea5dc4fdce95e4a0"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.0/t3-0.2.0-linux-arm64.tar.gz"
      sha256 "a2fcee42cbe79c08023c664fef7fc751d8f82969ecaa13a8aad72c1b39ca509a"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.0/t3-0.2.0-linux-x64.tar.gz"
      sha256 "ec26a206432a54f18a21210cdfccd77d0b5390fde45b6716743c96f65133f82e"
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
