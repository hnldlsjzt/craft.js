/**
输出补丁文件，以便实际项目，即时测试Craft侧的改动，而不是在功能没有在实际项目验证之前，就发包

打包指令：


```powershell
yarn patch:deeplogic-designer --target E:/code/deeplogic.designer
```
*/


const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
// utils is external to the core bundle; both packages must be patched together.
const packages = ['utils', 'core'].map((folder) => {
  const directory = path.join(root, 'packages', folder);
  const manifest = require(path.join(directory, 'package.json'));
  return { directory, name: manifest.name, version: manifest.version };
});

function readTargetArg() {
  const args = process.argv.slice(2);
  const index = args.indexOf('--target');
  if (index >= 0) return args[index + 1];
  const inline = args.find((arg) => arg.startsWith('--target='));
  if (inline) return inline.slice('--target='.length);
  return process.env.DEEPLOGIC_DESIGNER_DIR;
}

function run(command, args, cwd) {
  const executable = process.platform === 'win32' ? `${command}.cmd` : command;
  execFileSync(executable, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

function copyBuildOutput(source, target) {
  for (const folder of ['dist', 'lib']) {
    const sourceFolder = path.join(source, folder);
    const targetFolder = path.join(target, folder);
    if (!fs.existsSync(sourceFolder)) {
      throw new Error(`Missing ${sourceFolder}; build the package first`);
    }
    fs.rmSync(targetFolder, { recursive: true, force: true });
    fs.cpSync(sourceFolder, targetFolder, { recursive: true });
  }
}

function main() {
  const target = readTargetArg();
  if (!target) {
    throw new Error(
      'Usage: yarn patch:deeplogic-designer --target <deeplogic.designer path> (or set DEEPLOGIC_DESIGNER_DIR)'
    );
  }

  const targetRoot = path.resolve(target);
  const targetPackagePath = path.join(targetRoot, 'package.json');
  if (!fs.existsSync(targetPackagePath)) {
    throw new Error(`Target package.json was not found: ${targetRoot}`);
  }

  const targetPackage = JSON.parse(fs.readFileSync(targetPackagePath, 'utf8'));
  const patchedDependencies = targetPackage.pnpm?.patchedDependencies || {};
  const corePackage = packages.find((pkg) => pkg.name === '@craftjs/core');
  const patchKey = `${corePackage.name}@${corePackage.version}`;
  const targetPatchPath = patchedDependencies[patchKey];
  if (!targetPatchPath) {
    const available = Object.keys(patchedDependencies)
      .filter((key) => key.startsWith('@craftjs/core@'))
      .join(', ');
    throw new Error(
      `Craft.js version mismatch: current packages/core is ${corePackage.version}, ` +
        `but the target has ${
          available || 'no @craftjs/core patched dependency'
        }. ` +
        'Use a Craft.js branch matching the target base version before generating this patch.'
    );
  }

  for (const pkg of packages) {
    if (targetPackage.pnpm?.overrides?.[pkg.name]) {
      throw new Error(
        `Remove the ${pkg.name} override from the target before using local patches.`
      );
    }
    const existing = Object.keys(patchedDependencies).filter((key) =>
      key.startsWith(`${pkg.name}@`)
    );
    if (existing.some((key) => key !== `${pkg.name}@${pkg.version}`)) {
      throw new Error(
        `Patch version mismatch for ${pkg.name}: ${existing.join(', ')}`
      );
    }
  }

  // Build both first, so a build failure does not leave a half-updated target.
  for (const pkg of packages) {
    console.log(`Building ${pkg.name}@${pkg.version}...`);
    run('yarn', ['workspace', pkg.name, 'build'], root);
  }

  for (const pkg of packages) {
    const key = `${pkg.name}@${pkg.version}`;
    const patchesDir = path.dirname(
      patchedDependencies[key] || targetPatchPath
    );
    const editDir = fs.mkdtempSync(path.join(os.tmpdir(), 'craftjs-patch-'));
    try {
      console.log(`Extracting unpatched ${key}...`);
      run(
        'pnpm',
        ['patch', key, '--ignore-existing', '--edit-dir', editDir],
        targetRoot
      );
      copyBuildOutput(pkg.directory, editDir);

      // patch-commit registers a previously missing utils patch and updates the lockfile.
      run(
        'pnpm',
        ['patch-commit', editDir, '--patches-dir', patchesDir],
        targetRoot
      );
      console.log(`Generated patch for ${key} in ${patchesDir}`);
    } finally {
      fs.rmSync(editDir, { recursive: true, force: true });
    }
  }
}

try {
  main();
} catch (error) {
  console.error(`Craft.js designer patch failed: ${error.message}`);
  process.exitCode = 1;
}
