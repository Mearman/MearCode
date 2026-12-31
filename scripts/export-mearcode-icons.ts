#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- Standalone asset script.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import sharp from "sharp";

import {
  MEARCODE_ICON_BACKGROUND_COLOR,
  MEARCODE_ICON_COMPOSER_PROJECT,
  MEARCODE_ICON_PATHS,
  MEARCODE_ICON_SOURCE_SVG,
} from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

const REPO_ROOT = NodePath.resolve(import.meta.dirname, "..");
// The classic macOS safe area: an 824px body inset 100px on every side of the 1024px canvas.
const MAC_CANVAS = 1024;
const MAC_BODY = 824;
const MAC_INSET = (MAC_CANVAS - MAC_BODY) / 2;

const renderSquare = (svg: Buffer, size: number) =>
  sharp(svg, { density: 384 }).resize(size, size).png().toBuffer();

// Android draws MEARCODE_ICON_BACKGROUND_COLOR behind the adaptive foreground and masks the
// central 72dp of 108dp, inside which the logo's mark already sits; the splash shows the whole
// logo within the inner two thirds of its canvas.
const ANDROID_ADAPTIVE_CANVAS = 432;
const ANDROID_SPLASH_CANVAS = 1152;
const ANDROID_SPLASH_BODY = 576;

const withoutBackground = (svg: Buffer) => {
  const background = `<rect width="1024" height="1024" rx="230" fill="${MEARCODE_ICON_BACKGROUND_COLOR}"/>`;
  const source = svg.toString("utf8");
  if (source.split(background).length !== 2) {
    throw new Error(`${MEARCODE_ICON_SOURCE_SVG} no longer has exactly one ${background}.`);
  }
  return Buffer.from(source.replace(background, ""));
};

const renderCentred = async (svg: Buffer, canvas: number, body: number) =>
  sharp({
    create: {
      width: canvas,
      height: canvas,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      { input: await renderSquare(svg, body), left: (canvas - body) / 2, top: (canvas - body) / 2 },
    ])
    .png()
    .toBuffer();

const renderMacOs = async (svg: Buffer) =>
  sharp({
    create: {
      width: MAC_CANVAS,
      height: MAC_CANVAS,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: await renderSquare(svg, MAC_BODY), left: MAC_INSET, top: MAC_INSET }])
    .png()
    .toBuffer();

// The mark alone, as drawn in the logo, and the box that bounds it.
const MARK_PATH = "M292 752V272H402L512 472L622 272H732V752H632V442L547 597H477L392 442V752H292Z";
const MARK = { x: 292, y: 272, width: 440, height: 480 };

// Variants keep the logo and differ only in background, so builds stay tellable apart.
const VARIANT_BACKGROUND = {
  dev: "#2F5BD0",
  nightly: "#2A1B5E",
  prod: MEARCODE_ICON_BACKGROUND_COLOR,
} as const;
type Variant = keyof typeof VARIANT_BACKGROUND;

const markSvg = (
  width: number,
  height: number,
  markHeight: number,
  fill: string,
  centreY = 0.5,
) => {
  const scale = markHeight / MARK.height;
  const left = (width - MARK.width * scale) / 2 - MARK.x * scale;
  const top = height * centreY - markHeight / 2 - MARK.y * scale;
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" fill="none" xmlns="http://www.w3.org/2000/svg">
<path transform="translate(${left.toFixed(3)} ${top.toFixed(3)}) scale(${scale.toFixed(6)})" d="${MARK_PATH}" fill="${fill}"/>
</svg>
`;
};

const renderMark = (width: number, height: number, markHeight: number, fill: string) =>
  sharp(Buffer.from(markSvg(width, height, markHeight, fill)))
    .png()
    .toBuffer();

const iconComposerColor = (hex: string) =>
  `srgb:${[1, 3, 5].map((at) => (Number.parseInt(hex.slice(at, at + 2), 16) / 255).toFixed(5)).join(",")},1.00000`;

// The Icon Composer project of a variant: the mark in Assets/text.svg over the variant's colour.
const composerProject = (name: Variant) => {
  const project = {
    fill: { solid: iconComposerColor(VARIANT_BACKGROUND[name]) },
    groups: [
      {
        layers: [
          {
            "image-name": "text.svg",
            name: "Text",
            position: { scale: 8.5, "translation-in-points": [0, 0] },
          },
        ],
        shadow: { kind: "neutral", opacity: 0.5 },
        translucency: { enabled: true, value: 0.5 },
      },
    ],
    "supported-platforms": { circles: ["watchOS"], squares: "shared" },
  };
  return Buffer.from(`${JSON.stringify(project, null, 2)}\n`);
};

const renderSolid = (size: number, color: string) =>
  sharp({ create: { width: size, height: size, channels: 4, background: color } })
    .png()
    .toBuffer();

const renderSplash = (background: string, fill: string) =>
  sharp(Buffer.from(markSvg(1920, 1140, 220, fill, 0.47)))
    .flatten({ background })
    .png()
    .toBuffer();

/**
 * Upstream's brand asset paths, redrawn with MearCode's art. They keep upstream's names so that
 * nothing which reads them changes, and a merge that restores upstream's art fails the check.
 */
async function renderReplacedIcons(logo: Buffer): Promise<ReadonlyArray<[string, Buffer]>> {
  const background = `fill="${MEARCODE_ICON_BACKGROUND_COLOR}"`;
  const variant = (name: Variant) =>
    Buffer.from(logo.toString("utf8").replace(background, `fill="${VARIANT_BACKGROUND[name]}"`));
  // iOS masks its own corners, so its icons fill the canvas.
  const fullBleed = (name: Variant) =>
    renderSquare(Buffer.from(variant(name).toString("utf8").replace(' rx="230"', "")), 1024);
  const ico = async (name: Variant) =>
    encodePngIco(
      await Promise.all(
        WINDOWS_ICON_SIZES.map(async (size) => ({
          size,
          contents: await renderSquare(variant(name), size),
        })),
      ),
    );

  const files: Array<[string, Buffer]> = [];
  const sets = [
    ["dev", "assets/dev/blueprint", "assets/dev/blueprint"],
    ["nightly", "assets/nightly/nightly", "assets/nightly/nightly"],
    ["prod", "assets/prod/black", "assets/prod/t3-black"],
  ] as const;
  for (const [name, app, web] of sets) {
    files.push(
      [`${app}-ios-1024.png`, await fullBleed(name)],
      [`${app}-macos-1024.png`, await renderMacOs(variant(name))],
      [`${app}-universal-1024.png`, await renderSquare(variant(name), 1024)],
      [`${web}-web-apple-touch-180.png`, await renderSquare(variant(name), 180)],
      [`${web}-web-favicon-16x16.png`, await renderSquare(variant(name), 16)],
      [`${web}-web-favicon-32x32.png`, await renderSquare(variant(name), 32)],
      [`${web}-web-favicon.ico`, await ico(name)],
      [`${web}-web-icon-192x192.png`, await renderSquare(variant(name), 192)],
      [`${web}-web-icon-512x512.png`, await renderSquare(variant(name), 512)],
      [`${web}-windows.ico`, await ico(name)],
    );
  }
  // The web client's public copies are the development set.
  for (const [file, size] of [
    ["apple-touch-icon.png", 180],
    ["favicon-16x16.png", 16],
    ["favicon-32x32.png", 32],
    ["icon-192x192.png", 192],
    ["icon-512x512.png", 512],
  ] as const) {
    files.push([`apps/web/public/${file}`, await renderSquare(variant("dev"), size)]);
  }
  files.push(
    ["apps/web/public/favicon.ico", await ico("dev")],
    ["apps/docs/public/favicon.ico", await ico("prod")],
    ["apps/docs/public/apple-touch-icon.png", await renderSquare(variant("prod"), 180)],
    ["apps/docs/public/logo.svg", logo],
    ["assets/prod/logo.svg", logo],
  );
  const foreground = await renderSquare(withoutBackground(logo), ANDROID_ADAPTIVE_CANVAS);
  files.push(
    ["apps/mobile/assets/android-icon-foreground.png", foreground],
    ["apps/mobile/assets/android-icon-mark.png", foreground],
    [
      "apps/mobile/assets/android-icon-background-dev.png",
      await renderSolid(ANDROID_ADAPTIVE_CANVAS, VARIANT_BACKGROUND.dev),
    ],
    [
      "apps/mobile/assets/android-icon-background-nightly.png",
      await renderSolid(ANDROID_ADAPTIVE_CANVAS, VARIANT_BACKGROUND.nightly),
    ],
    ["apps/mobile/assets/android-notification-icon.png", await renderMark(96, 96, 56, "white")],
    ["apps/mobile/assets/splash/welcome-dark.png", await renderSplash("#000000", "white")],
    ["apps/mobile/assets/splash/welcome-light.png", await renderSplash("#FFFFFF", "#17171C")],
    ["apps/mobile/assets/welcome-motion/mark.png", await renderMark(420, 324, 280, "#DCE9FF")],
    [
      "apps/mobile/assets/welcome-motion/light/mark.png",
      await renderMark(420, 324, 280, "#17171C"),
    ],
  );
  files.push(
    ["assets/dev/app-icon.icon/icon.json", composerProject("dev")],
    ["assets/nightly/app-icon.icon/icon.json", composerProject("nightly")],
    [`${MEARCODE_ICON_COMPOSER_PROJECT}/icon.json`, composerProject("prod")],
  );
  // The Icon Composer projects and the widget draw the mark from these.
  const composerMark = Buffer.from(markSvg(128, 128, 57, "white", 65 / 128));
  files.push(
    ["assets/dev/app-icon.icon/Assets/text.svg", composerMark],
    ["assets/nightly/app-icon.icon/Assets/text.svg", composerMark],
    ["assets/prod/app-icon.icon/Assets/text.svg", composerMark],
    [`${MEARCODE_ICON_COMPOSER_PROJECT}/Assets/text.svg`, composerMark],
    ["apps/mobile-nitro/ios/ReactNitro/AppIcon.icon/Assets/text.svg", composerMark],
    ["apps/mobile/assets/widget/T3Mark.svg", composerMark],
    [
      "apps/mobile-nitro/ios/ReactNitro/Assets.xcassets/T3Wordmark.imageset/wordmark.svg",
      composerMark,
    ],
  );
  return files;
}

/** Every MearCode icon, by repository-relative path, rendered from the logo SVG. */
export async function renderMearcodeIcons(): Promise<ReadonlyMap<string, Buffer>> {
  const svg = NodeFS.readFileSync(NodePath.join(REPO_ROOT, MEARCODE_ICON_SOURCE_SVG));
  const ico = encodePngIco(
    await Promise.all(
      WINDOWS_ICON_SIZES.map(async (size) => ({ size, contents: await renderSquare(svg, size) })),
    ),
  );
  return new Map<string, Buffer>([
    [MEARCODE_ICON_PATHS.macIconPng, await renderMacOs(svg)],
    [MEARCODE_ICON_PATHS.linuxIconPng, await renderSquare(svg, 1024)],
    [MEARCODE_ICON_PATHS.webIcon512Png, await renderSquare(svg, 512)],
    [MEARCODE_ICON_PATHS.webIcon192Png, await renderSquare(svg, 192)],
    [MEARCODE_ICON_PATHS.webAppleTouchIconPng, await renderSquare(svg, 180)],
    [MEARCODE_ICON_PATHS.webFavicon32Png, await renderSquare(svg, 32)],
    [MEARCODE_ICON_PATHS.webFavicon16Png, await renderSquare(svg, 16)],
    [MEARCODE_ICON_PATHS.windowsIconIco, ico],
    [MEARCODE_ICON_PATHS.webFaviconIco, ico],
    [
      MEARCODE_ICON_PATHS.androidForegroundPng,
      await renderSquare(withoutBackground(svg), ANDROID_ADAPTIVE_CANVAS),
    ],
    [
      MEARCODE_ICON_PATHS.androidSplashPng,
      await renderCentred(svg, ANDROID_SPLASH_CANVAS, ANDROID_SPLASH_BODY),
    ],
    ...(await renderReplacedIcons(svg)),
  ]);
}

const decodePixels = async (contents: Buffer) => {
  const { data, info } = await sharp(contents)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
};

// Compares decoded pixels, not bytes, so a different PNG encoder build cannot fail the check.
const samePixels = async (left: Buffer, right: Buffer) => {
  const [a, b] = await Promise.all([decodePixels(left), decodePixels(right)]);
  return a.width === b.width && a.height === b.height && a.data.equals(b.data);
};

const icoRenditions = (ico: Buffer): ReadonlyArray<Buffer> =>
  Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
    const entry = 6 + index * 16;
    const offset = ico.readUInt32LE(entry + 12);
    return ico.subarray(offset, offset + ico.readUInt32LE(entry + 8));
  });

// Compares parsed JSON, so the repository's formatter may lay the file out its own way.
const sameJson = (left: Buffer, right: Buffer) =>
  NodeUtil.isDeepStrictEqual(JSON.parse(left.toString("utf8")), JSON.parse(right.toString("utf8")));

const matches = async (path: string, expected: Buffer, committed: Buffer) => {
  if (path.endsWith(".json")) return sameJson(committed, expected);
  if (path.endsWith(".svg")) return committed.equals(expected);
  if (!path.endsWith(".ico")) return samePixels(committed, expected);
  const [a, b] = [icoRenditions(committed), icoRenditions(expected)];
  if (a.length !== b.length) return false;
  const same = await Promise.all(a.map((rendition, index) => samePixels(rendition, b[index]!)));
  return same.every(Boolean);
};

/** The paths whose committed file is missing or no longer matches the logo SVG. */
export async function staleMearcodeIcons(): Promise<ReadonlyArray<string>> {
  const stale: Array<string> = [];
  for (const [path, expected] of await renderMearcodeIcons()) {
    const absolute = NodePath.join(REPO_ROOT, path);
    if (
      !NodeFS.existsSync(absolute) ||
      !(await matches(path, expected, NodeFS.readFileSync(absolute)))
    ) {
      stale.push(path);
    }
  }
  return stale;
}

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const stale = await staleMearcodeIcons();
    if (stale.length > 0) {
      console.error(
        `These MearCode icons are stale; run vp run icons:export:mearcode:\n${stale.join("\n")}`,
      );
      process.exit(1);
    }
  } else {
    for (const [path, contents] of await renderMearcodeIcons()) {
      NodeFS.writeFileSync(NodePath.join(REPO_ROOT, path), contents);
    }
  }
}
