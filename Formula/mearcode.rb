# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.24.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.0/t3-0.24.0-darwin-arm64.tar.gz"
      sha256 "1a8175ab798c8c648b4cb02039229de8dc97b06935096952fcd6fc031e81e355"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.0/t3-0.24.0-darwin-arm64.tar.gz"
      sha256 "1a8175ab798c8c648b4cb02039229de8dc97b06935096952fcd6fc031e81e355"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.0/t3-0.24.0-linux-arm64.tar.gz"
      sha256 "97c9d3ba1c73d9788e1a23d11886656a9c3d01cb1fe13ca16253999c5b3e4d9e"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.24.0/t3-0.24.0-linux-x64.tar.gz"
      sha256 "d18e3f1677f1cc45f1913ff36d298be15c3570433ccf550871fd44ca44e5ad96"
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
