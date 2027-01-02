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
      version "0.44.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.1/t3-0.44.1-linux-arm64.tar.gz"
      sha256 "d85784decbfff7c5568203b1a41cdd69376b1dd1f2807eee671ff29947d3c3d2"
    end
    on_intel do
      version "0.44.1"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.1/t3-0.44.1-linux-x64.tar.gz"
      sha256 "8d365fb7af0beeb73ff69a99ff6c94ab8ee023c5948d4eb70522b3012f3ddb4c"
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
