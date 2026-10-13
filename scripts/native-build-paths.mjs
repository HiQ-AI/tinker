// Bun's cross-drive metafile entries can be ../../.../D:/... or /D:/....
// Those prefixes describe a drive-absolute input, not a path on scratch's drive.
export function nativeGraphInput(input, platform = process.platform) {
  if (platform !== 'win32') return input;
  const driveInput = /^(?:[\\/]|(?:\.\.[\\/])+)([A-Za-z]:[\\/].*)$/.exec(input);
  return driveInput ? driveInput[1] : input;
}
import { win32 } from 'node:path';


export function nativeArchiveTool(platform = process.platform, systemRoot = process.env.SystemRoot) {
  return platform === 'win32' ? win32.join(systemRoot, 'System32', 'tar.exe') : 'tar';
}
