# Written by scripts/mearcode-package-manifests.ts; do not edit by hand.
class Mearcode < Formula
  desc "Unofficial T3 Code fork for running coding agents on your own machines"
  homepage "https://github.com/Mearman/MearCode"
  version "0.19.0"
  license "MIT"

  on_macos do
    # There is no Intel archive. Intel still needs a url, or brew fails before it can say why.
    depends_on arch: :arm64

    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.19.0/t3-0.19.0-darwin-arm64.tar.gz"
      sha256 "9e219ef664d96e6c6da8c07e8b48e80f034aa10e989412c827594c548e1db89a"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.19.0/t3-0.19.0-darwin-arm64.tar.gz"
      sha256 "9e219ef664d96e6c6da8c07e8b48e80f034aa10e989412c827594c548e1db89a"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/Mearman/MearCode/releases/download/v0.19.0/t3-0.19.0-linux-arm64.tar.gz"
      sha256 "183c17eb9f131563e2cb15ae513ac60c5876593af6cccdfd8e9fac99f071c4c9"
    end
    on_intel do
      url "https://github.com/Mearman/MearCode/releases/download/v0.19.0/t3-0.19.0-linux-x64.tar.gz"
      sha256 "a7af26af33f3deb2166ce93a10a529e9c44eedd7a8c5df971303d77540f5cd7e"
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
