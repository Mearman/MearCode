# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.22.1"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.1/t3-0.22.1-darwin-arm64.tar.gz"
      sha256 "ca1c92cb484574f1647f8683c79287d984892e5d0f43537869a7a639f32c1e96"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.1/t3-0.22.1-darwin-arm64.tar.gz"
      sha256 "ca1c92cb484574f1647f8683c79287d984892e5d0f43537869a7a639f32c1e96"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.1/t3-0.22.1-linux-arm64.tar.gz"
      sha256 "82f7816a7e55ec55bba26899358d1d0b77fdb441e8720c365d3812f7f9cdb100"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.22.1/t3-0.22.1-linux-x64.tar.gz"
      sha256 "5d01f00c152ddbc406a1e4464ab5162aa198ba2e34087ab9ca03881b3cd7a6be"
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
