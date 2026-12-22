# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.2.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.1/t3-0.2.1-darwin-arm64.tar.gz"
      sha256 "f27d41870ebf6ba264c6cd8ff5e457418046f88b6f4ed5a3fd7beeaee472b601"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.1/t3-0.2.1-darwin-arm64.tar.gz"
      sha256 "f27d41870ebf6ba264c6cd8ff5e457418046f88b6f4ed5a3fd7beeaee472b601"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.1/t3-0.2.1-linux-arm64.tar.gz"
      sha256 "4ffbf3e390152eb10ab75d2a5bb77855a18e44cb8e506e3b924fc5a93178c190"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.2.1/t3-0.2.1-linux-x64.tar.gz"
      sha256 "bb15b4456659e1a4106838558744166439d8a1bf20d086c5608aac9415387692"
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
