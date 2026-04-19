const fs = require('fs');
const path = require('path');

const appDir = path.resolve(__dirname, '..');
const projectRoot = path.resolve(appDir, '..');
const releaseDir = path.join(projectRoot, 'WordGPT-Release');
const runtimeBrowserScript = path.join(appDir, 'runtime', 'browser', 'chatgpt_bridge.user.js');

function rimraf(targetPath) {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function ensureDir(targetPath) {
  fs.mkdirSync(targetPath, { recursive: true });
}

function writeText(targetPath, content) {
  ensureDir(path.dirname(targetPath));
  fs.writeFileSync(targetPath, content, 'utf8');
}

if (!fs.existsSync(runtimeBrowserScript)) {
  console.error(`Missing protected browser script: ${runtimeBrowserScript}
Run: npm run build:assets`);
  process.exit(1);
}

rimraf(releaseDir);
ensureDir(releaseDir);
ensureDir(path.join(releaseDir, 'browser'));

fs.copyFileSync(path.join(projectRoot, 'manifest.xml'), path.join(releaseDir, 'manifest.xml'));
fs.copyFileSync(runtimeBrowserScript, path.join(releaseDir, 'browser', 'chatgpt_bridge.user.js'));

writeText(path.join(releaseDir, '交付说明.txt'), [
  '1. 双击 WordGPT-Bridge.exe 启动本地桥接。',
  '2. 将 manifest.xml 作为 Word 加载项清单导入。',
  '3. 在 Tampermonkey 中安装 browser/chatgpt_bridge.user.js。',
  '4. 浏览器中保持 ChatGPT 已登录，打开 WordGPT 任务窗格后即可直接使用。',
  '',
  '维护者常用命令：',
  'npm run build:release',
].join('\r\n'));

console.log(`Delivery folder prepared at ${releaseDir}`);
