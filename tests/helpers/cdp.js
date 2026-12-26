'use strict';
// Minimal dependency-free Chrome DevTools Protocol client for local browser QA.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function findChrome() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const home = os.homedir();
  const roots = [path.join(home, '.cache', 'ms-playwright')];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root).sort().reverse()) {
      for (const candidate of [
        path.join(root, dir, 'chrome-linux64', 'chrome'),
        path.join(root, dir, 'chrome-linux', 'chrome'),
        path.join(root, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
      ]) if (fs.existsSync(candidate)) return candidate;
    }
  }
  for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable']) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function launchOnce({ downloadDir } = {}) {
  const binary = findChrome();
  if (!binary) return null;
  const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'hub-qa-profile-'));
  const child = spawn(binary, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
    child.stderr.on('data', chunk => {
      buffer += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(buffer);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
    child.on('exit', code => reject(new Error(`Chrome exited early (${code})`)));
  });
  const port = new URL(wsUrl).port;
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const page = targets.find(item => item.type === 'page');
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  const requests = [];
  const errors = [];
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message}`)); else resolve(message.result);
    } else if (message.method) {
      if (message.method === 'Network.requestWillBeSent') requests.push(message.params.request.url);
      if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(arg => arg.value || arg.description).join(' '));
      for (const listener of listeners) listener(message);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  listeners.push(message => {
    if (message.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('DOM.enable');
  if (downloadDir) await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: false }).catch(() => send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir }));

  const api = {
    binary,
    requests,
    errors,
    send,
    async viewport(width, height = 800) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    },
    async eval(expression) {
      const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (result.exceptionDetails) throw new Error(`Page error: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
      return result.result.value;
    },
    async goto(url) {
      const loaded = new Promise(resolve => {
        const listener = message => { if (message.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(listener), 1); resolve(); } };
        listeners.push(listener);
      });
      await send('Page.navigate', { url });
      await loaded;
      await api.sleep(150);
    },
    async reload() {
      const loaded = new Promise(resolve => {
        const listener = message => { if (message.method === 'Page.loadEventFired') { listeners.splice(listeners.indexOf(listener), 1); resolve(); } };
        listeners.push(listener);
      });
      await send('Page.reload');
      await loaded;
      await api.sleep(150);
    },
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    async setFile(selector, filePath) {
      const { root } = await send('DOM.getDocument');
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector });
      await send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
    },
    async screenshot(file) {
      const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() {
      try { socket.close(); } catch { /* ignore */ }
      child.kill('SIGKILL');
      fs.rmSync(profile, { recursive: true, force: true });
    }
  };
  return api;
}

// Chrome occasionally fails to print its DevTools endpoint on a cold start: retry once.
async function launch(options) {
  try { return await launchOnce(options); } catch (error) {
    if (!findChrome()) throw error;
    return launchOnce(options);
  }
}

module.exports = { launch, findChrome };
