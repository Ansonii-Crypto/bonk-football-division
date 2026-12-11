// Generate the NSIS uninstaller as data, without running a generated executable.
// electron-builder uses this same reader on macOS. Keep its version pinned because
// these build-only APIs are internal to electron-builder.
const path = require('node:path');
const { build, Platform, Arch } = require('electron-builder');
const { WineVmManager } = require('app-builder-lib/out/vm/WineVm');
const { UninstallerReader } = require('app-builder-lib/out/targets/nsis/nsisUtil');
const { version } = require('../package.json');

const expectedInstaller = path.resolve(__dirname, '..', 'dist', `Omexi-Setup-${version}.exe`);
const originalExec = WineVmManager.prototype.exec;
WineVmManager.prototype.exec = function (file, args = [], options, ...rest) {
  if (process.platform === 'win32' && path.resolve(file) === expectedInstaller &&
      args.length === 0 && options?.env?.__COMPAT_LAYER === 'RunAsInvoker') {
    const uninstaller = path.join(path.dirname(file), `${path.basename(file, 'exe')}__uninstaller.exe`);
    return UninstallerReader.exec(file, uninstaller);
  }
  return originalExec.call(this, file, args, options, ...rest);
};

build({ targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64) }).catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => { WineVmManager.prototype.exec = originalExec; });
