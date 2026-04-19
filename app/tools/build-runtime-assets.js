const fs = require('fs');
const path = require('path');
const JavaScriptObfuscator = require('javascript-obfuscator');

const appDir = path.resolve(__dirname, '..');
const projectRoot = path.resolve(appDir, '..');
const runtimeDir = path.join(appDir, 'runtime');

function rimraf(targetPath) {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function copyDir(sourceDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const targetPath = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      copyDir(sourcePath, targetPath);
    } else {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
}

function obfuscateJavaScriptFile(targetPath, options = {}) {
  const source = fs.readFileSync(targetPath, 'utf8');
  const result = JavaScriptObfuscator.obfuscate(source, {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.2,
    deadCodeInjection: false,
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: false,
    stringArray: true,
    stringArrayCallsTransform: true,
    stringArrayEncoding: ['base64'],
    stringArrayRotate: true,
    stringArrayThreshold: 0.75,
    transformObjectKeys: true,
    unicodeEscapeSequence: false,
    ...options,
  });
  fs.writeFileSync(targetPath, result.getObfuscatedCode(), 'utf8');
}

function obfuscateUserscript(targetPath) {
  const source = fs.readFileSync(targetPath, 'utf8');
  const match = source.match(/^(\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\s*)/);
  const header = match ? match[1] : '';
  const body = match ? source.slice(header.length) : source;
  const result = JavaScriptObfuscator.obfuscate(body, {
    compact: true,
    controlFlowFlattening: true,
    controlFlowFlatteningThreshold: 0.12,
    deadCodeInjection: false,
    identifierNamesGenerator: 'hexadecimal',
    renameGlobals: false,
    selfDefending: false,
    simplify: true,
    splitStrings: false,
    stringArray: true,
    stringArrayCallsTransform: true,
    stringArrayEncoding: ['base64'],
    stringArrayRotate: true,
    stringArrayThreshold: 0.72,
    unicodeEscapeSequence: false,
  });
  fs.writeFileSync(targetPath, `${header}${result.getObfuscatedCode()}`, 'utf8');
}

rimraf(runtimeDir);
copyDir(path.join(projectRoot, 'word-addon'), path.join(runtimeDir, 'word-addon'));
copyDir(path.join(projectRoot, 'browser'), path.join(runtimeDir, 'browser'));

obfuscateJavaScriptFile(path.join(runtimeDir, 'word-addon', 'taskpane.js'));
obfuscateUserscript(path.join(runtimeDir, 'browser', 'chatgpt_bridge.user.js'));

console.log(`Protected runtime assets built at ${runtimeDir}`);
