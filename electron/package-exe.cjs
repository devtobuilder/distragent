// electron/package-exe.cjs — Builds native Windows Distragent.exe in release/Distragent-win32-x64/
const path = require('node:path');
const fs = require('node:fs');
const { packager } = require('@electron/packager');

async function main() {
  const root = path.resolve(__dirname, '..');
  const stageDir = path.join(root, '.electron-stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(stageDir, 'electron'), { recursive: true });

  // Minimal clean desktop shell payload (connects to live C:\Users\pickl\Distragent server & data)
  const stagePkg = {
    name: 'distragent',
    productName: 'Distragent',
    version: '1.0.0',
    description: 'Distragent — 100% Local 3-GPU AI Syndicate Desktop App',
    main: 'electron/main.cjs',
  };
  fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(stagePkg, null, 2));
  for (const f of ['main.cjs', 'preload.cjs', 'icon.ico', 'icon.png']) {
    const src = path.join(root, 'electron', f);
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(stageDir, 'electron', f));
  }

  const electronPkg = JSON.parse(fs.readFileSync(path.join(root, 'node_modules', 'electron', 'package.json'), 'utf8'));
  const appPaths = await packager({
    dir: stageDir,
    name: 'Distragent',
    platform: 'win32',
    arch: 'x64',
    out: path.join(root, 'release'),
    overwrite: true,
    asar: false,
    icon: path.join(root, 'electron', 'icon.ico'),
    electronVersion: electronPkg.version,
    appBundleId: 'com.distragent.desktop',
    win32metadata: {
      CompanyName: 'Distragent',
      FileDescription: 'Distragent — Local 3-GPU AI Syndicate',
      OriginalFilename: 'Distragent.exe',
      ProductName: 'Distragent',
      InternalName: 'Distragent',
    },
  });

  fs.rmSync(stageDir, { recursive: true, force: true });
  console.log('[package-exe] Built native Windows executable at:', appPaths.join(', '));
}

main().catch((err) => {
  console.error('[package-exe] Failed:', err);
  process.exit(1);
});
