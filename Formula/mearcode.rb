# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      version "0.44.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.4/t3-0.44.4-darwin-arm64.tar.gz"
      sha256 "9fb157cd717f9708933fd552f4d16afe1efc6cda4a5a97b5206b69fd08237f06"
    end
    on_intel do
      version "0.44.4"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.4/t3-0.44.4-darwin-arm64.tar.gz"
      sha256 "9fb157cd717f9708933fd552f4d16afe1efc6cda4a5a97b5206b69fd08237f06"
    end
  end

  on_linux do
    on_arm do
      version "0.44.7"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.7/t3-0.44.7-linux-arm64.tar.gz"
      sha256 "1ce7c8b7af0be1da6729819d78e6d3a7b3731359c19fcd944b18f5d05ac4d8ed"
    end
    on_intel do
      version "0.44.7"
      url "https://github.com/Mearman/MearCode/releases/download/v0.44.7/t3-0.44.7-linux-x64.tar.gz"
      sha256 "65bd8b1d74d765403edd7a56edfeb57fa7cdff524eb407183940f0eaafcfcd7e"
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
