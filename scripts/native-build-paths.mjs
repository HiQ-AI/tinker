// Bun's Windows metafile can emit /D:/... instead of D:/.... Keep the drive
// before Node resolves the graph entry against the compiler scratch directory.
export function nativeGraphInput(input, platform = process.platform) {
  return platform === 'win32' && /^\/[A-Za-z]:[\\/]/.test(input) ? input.slice(1) : input;
}
