# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.1/t3-0.44.1-darwin-arm64.tar.gz"
      sha256 "c6b301bdf35b1816c0f99df4f9daae33bf2bc7cdf60343da831154bb26ec37b3"
    end
    on_intel do
      version "0.44.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.1/t3-0.44.1-darwin-arm64.tar.gz"
      sha256 "c6b301bdf35b1816c0f99df4f9daae33bf2bc7cdf60343da831154bb26ec37b3"
    end
  end

  on_linux do
    on_arm do
      version "0.44.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.2/t3-0.44.2-linux-arm64.tar.gz"
      sha256 "4154bfcea3abe25c895d137adb5005506ae6b1e0beb4ba616a23960787e94e2a"
    end
    on_intel do
      version "0.44.2"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.2/t3-0.44.2-linux-x64.tar.gz"
      sha256 "c0d05cbf2e6b5d4de8e8ec2a5bc73c6a6b98dd3bdd813aac91dd3f481fc97619"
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
