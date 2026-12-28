# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.28.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.28.0/t3-0.28.0-darwin-arm64.tar.gz"
      sha256 "051f63c648009e26fed8b4ee815989a7eaa9bcb5601614ffaae2619ede059359"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.28.0/t3-0.28.0-darwin-arm64.tar.gz"
      sha256 "051f63c648009e26fed8b4ee815989a7eaa9bcb5601614ffaae2619ede059359"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.28.0/t3-0.28.0-linux-arm64.tar.gz"
      sha256 "d46932fa525533c6d7adf60029ec6917addb577a8b7b8a3a8035cf7276f451d5"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.28.0/t3-0.28.0-linux-x64.tar.gz"
      sha256 "1ac68aed07fdb9bbc2933be1864aa53b51495955d75ed0fb7fe79913c3af7063"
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
