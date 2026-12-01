const path = require('path');
const rceditMod = require('rcedit');
const rcedit = rceditMod.rcedit || rceditMod.default || rceditMod;

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const iconPath = path.join(context.packager.projectDir, 'build', 'icon.ico');
  console.log(`  • rcedit injecting icon into ${exePath}`);
  await rcedit(exePath, {
    icon: iconPath,
    'version-string': {
      ProductName: 'Antigravity switcher',
      FileDescription: 'Antigravity switcher - 100% Offline Account Switcher',
      CompanyName: 'Antigravity switcher'
    }
  });
};
