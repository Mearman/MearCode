# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.4.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.4.0/t3-0.4.0-darwin-arm64.tar.gz"
      sha256 "3273bb2414e494d39043e1743fb93a1b2c7e34ed463e7d47a4f06a2c4d6bb835"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.4.0/t3-0.4.0-darwin-arm64.tar.gz"
      sha256 "3273bb2414e494d39043e1743fb93a1b2c7e34ed463e7d47a4f06a2c4d6bb835"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.4.0/t3-0.4.0-linux-arm64.tar.gz"
      sha256 "076a36ed16962df3c3c9f308890f83b94d86fe87cea94221226eed8d42292d7c"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.4.0/t3-0.4.0-linux-x64.tar.gz"
      sha256 "3b175d8874f143e1b8adcde54f657b9f34f41a0347749169f2e68338c00676b9"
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
