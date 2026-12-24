// 跨平台查找用于 CDP 验收的 Chromium 浏览器；CHROME_PATH / CHROME_BIN 优先。
'use strict';
const fs = require('fs');
const path = require('path');

function findChrome() {
  const explicit = process.env.CHROME_PATH || process.env.CHROME_BIN;
  if (explicit) return explicit;

  const candidates = [];
  if (process.platform === 'win32') {
    const roots = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA]
      .filter(Boolean);
    for (const root of roots) {
      candidates.push(
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(root, 'Chromium', 'Application', 'chrome.exe'),
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      );
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
      '/usr/bin/microsoft-edge',
    );
  }
  const found = candidates.find((file) => fs.existsSync(file));
  if (found) return found;
  if (process.platform === 'win32') return candidates[0] || 'chrome.exe';
  if (process.platform === 'darwin') return candidates[0];
  return 'google-chrome';
}

module.exports = { findChrome };
