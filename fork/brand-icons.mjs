import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { readAsarFile, replaceAsarFile } from "./asar.mjs";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const ASAR_ICON_DIR = "apps/desktop/prod-resources";

export const WINDOWS_ICON = NodePath.join(ROOT, "assets/prod/t3-black-windows.ico");
const MAC_ICON_PNG = NodePath.join(ROOT, "assets/prod/black-macos-1024.png");

export function replaceAsarIcons(asar, icons) {
  for (const [name, content] of Object.entries(icons)) {
    const file = `${ASAR_ICON_DIR}/${name}`;
    readAsarFile(asar, file);
    replaceAsarFile(asar, file, content);
  }
}

export function buildMacIcons(workDir) {
  const iconset = NodePath.join(workDir, "icon.iconset");
  NodeFS.rmSync(iconset, { recursive: true, force: true });
  NodeFS.mkdirSync(iconset, { recursive: true });
  const sips = (size, out) =>
    NodeChildProcess.execFileSync(
      "sips",
      ["-z", `${size}`, `${size}`, MAC_ICON_PNG, "--out", out],
      {
        stdio: "ignore",
      },
    );
  for (const size of [16, 32, 128, 256, 512]) {
    sips(size, NodePath.join(iconset, `icon_${size}x${size}.png`));
    sips(size * 2, NodePath.join(iconset, `icon_${size}x${size}@2x.png`));
  }
  const icns = NodePath.join(workDir, "icon.icns");
  const png = NodePath.join(workDir, "icon.png");
  NodeChildProcess.execFileSync("iconutil", ["-c", "icns", iconset, "-o", icns]);
  sips(512, png);
  return { "icon.icns": NodeFS.readFileSync(icns), "icon.png": NodeFS.readFileSync(png) };
}

export function stripAuthenticode(file) {
  const exe = NodeFS.readFileSync(file);
  const pe = exe.readUInt32LE(0x3c);
  const optional = pe + 24;
  const directories = optional + (exe.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const security = directories + 8 * 4;
  const offset = exe.readUInt32LE(security);
  const size = exe.readUInt32LE(security + 4);
  if (size === 0) return false;
  if (offset + size !== exe.length) throw new Error(`${file} has data after its signature`);
  exe.writeUInt32LE(0, security);
  exe.writeUInt32LE(0, security + 4);
  NodeFS.writeFileSync(file, exe.subarray(0, offset));
  return true;
}
