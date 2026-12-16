import { accessSync, constants } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
try {
  // Electron is optional for the web studio. npm ci can succeed even if
  // downloading the native desktop executable failed.
  const binary = require('electron');
  accessSync(binary, constants.X_OK);
  console.log(`Electron ${require('electron/package.json').version} · 桌宠运行时已安装`);
} catch (error) {
  console.error('缺少可执行的 Electron。请按 README 的安装说明重装依赖后再运行自测。');
  console.error(error.message);
  process.exitCode = 1;
}
