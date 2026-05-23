import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import process from 'node:process';

const require = createRequire(import.meta.url);

const packageMap = {
  'linux:x64': ['@rollup/rollup-linux-x64-gnu', '@rollup/rollup-linux-x64-musl'],
  'linux:arm64': ['@rollup/rollup-linux-arm64-gnu', '@rollup/rollup-linux-arm64-musl'],
  'win32:x64': ['@rollup/rollup-win32-x64-msvc'],
  'win32:arm64': ['@rollup/rollup-win32-arm64-msvc'],
  'darwin:x64': ['@rollup/rollup-darwin-x64'],
  'darwin:arm64': ['@rollup/rollup-darwin-arm64']
};

const runtimeKey = `${process.platform}:${process.arch}`;
const candidates = packageMap[runtimeKey] || [];

if (!candidates.length) {
  console.log(`[rollup-fix] No known Rollup native package for ${runtimeKey}. Skipping.`);
  process.exit(0);
}

const hasPackage = (pkg) => {
  try {
    require.resolve(pkg);
    return true;
  } catch {
    return false;
  }
};

if (candidates.some(hasPackage)) {
  process.exit(0);
}

console.warn(`[rollup-fix] Missing Rollup native dependency for ${runtimeKey}. Attempting installation...`);

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
for (const pkg of candidates) {
  const result = spawnSync(npmCmd, ['install', '--no-save', pkg], {
    stdio: 'inherit',
    shell: false
  });

  if (result.status === 0 && hasPackage(pkg)) {
    console.log(`[rollup-fix] Installed ${pkg}`);
    process.exit(0);
  }
}

console.error('[rollup-fix] Automatic fix failed.');
console.error(`[rollup-fix] Try manually: npm install --no-save ${candidates.join(' ')}`);
process.exit(1);
