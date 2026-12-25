# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.17.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.0/t3-0.17.0-darwin-arm64.tar.gz"
      sha256 "752aad48cd58e3342fd5d8e51b71e76084c9c2527914b26345170739e6b65a5a"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.0/t3-0.17.0-darwin-arm64.tar.gz"
      sha256 "752aad48cd58e3342fd5d8e51b71e76084c9c2527914b26345170739e6b65a5a"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.0/t3-0.17.0-linux-arm64.tar.gz"
      sha256 "088934f5cc94840ef6dc3e71be8cdf3afb0fd240954d539f1eaf4572fd4d01d3"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.17.0/t3-0.17.0-linux-x64.tar.gz"
      sha256 "6507f14eabf5465b17bc653fdc1e051444b88f8a49b037eee055c9727783a742"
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
