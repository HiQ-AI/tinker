// Bun's cross-drive metafile entries can be ../../.../D:/... or /D:/....
// Those prefixes describe a drive-absolute input, not a path on scratch's drive.
export function nativeGraphInput(input, platform = process.platform) {
  if (platform !== 'win32') return input;
  const driveInput = /^(?:[\\/]|(?:\.\.[\\/])+)([A-Za-z]:[\\/].*)$/.exec(input);
  return driveInput ? driveInput[1] : input;
}
