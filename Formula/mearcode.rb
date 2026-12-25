# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.13.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.13.0/t3-0.13.0-darwin-arm64.tar.gz"
      sha256 "88b3663e2bb8443549db8ff19a41ffb5e732246d9304c1d486240ad7148ef5bf"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.13.0/t3-0.13.0-darwin-arm64.tar.gz"
      sha256 "88b3663e2bb8443549db8ff19a41ffb5e732246d9304c1d486240ad7148ef5bf"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.13.0/t3-0.13.0-linux-arm64.tar.gz"
      sha256 "c1b477fe7c76b438c4f459a707f211d47a55c041f60418ed4a758377cc6b58fa"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.13.0/t3-0.13.0-linux-x64.tar.gz"
      sha256 "970717b9d36292c3c71c4f771026eb006001c913691fa9a76d11529cbf7cfd3d"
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
