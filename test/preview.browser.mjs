import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

// Set CHROME_PATH to a Chromium executable; on Node 20 also pass --experimental-websocket.
const chromePath = process.env.CHROME_PATH;

async function eventually(check, reason, timeout = 5000) {
  const deadline = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await sleep(50);
  } while (Date.now() < deadline);
  assert.fail(reason);
}

test('the example wrap pauses and resumes with keyboard or touch and loops by default', {
  skip: !chromePath && 'Set CHROME_PATH to run the browser smoke test',
}, async () => {
  let serveDemo;
  const demoReady = new Promise((resolve) => { serveDemo = resolve; });
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = pathname === '/' ? '/index.html' : pathname;
    if (!/^\/(?:index\.html|site\.config\.json|assets\/[\w/-]+\.(?:js|css)|data\/wraps\/demo\.json)$/.test(file)) {
      res.writeHead(404).end();
      return;
    }
    if (file === '/data/wraps/demo.json') await demoReady;
    const type = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json' };
    try {
      const body = await readFile(new URL(`..${file}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': type[file.split('.').at(-1)] }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');

  const profile = resolve(`.preview-browser-${randomUUID()}`);
  const browser = spawn(chromePath, [
    '--headless', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-background-networking', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let browserLog = '';
  browser.stderr.setEncoding('utf8').on('data', (data) => { browserLog += data; });
  const finished = once(browser, 'close').catch(() => {});
  const pending = new Map();
  let id = 0;
  let sessionId;
  let send;
  let socket;

  try {
    await once(browser, 'spawn');
    const [port, path] = (await eventually(() => readFile(`${profile}/DevToolsActivePort`, 'utf8').catch(() => null),
      'Chromium did not start its debugging endpoint')).trim().split(/\r?\n/);
    socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    await once(socket, 'open');
    socket.addEventListener('message', ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      pending.get(id)?.(error ? new Error(error.message) : null, result);
    });
    send = (method, params = {}) => new Promise((resolve, reject) => {
      const callId = ++id;
      const timeout = setTimeout(() => {
        pending.delete(callId);
        reject(new Error(`${method} did not respond`));
      }, 5000);
      pending.set(callId, (error, result) => {
        clearTimeout(timeout);
        pending.delete(callId);
        if (error) reject(error);
        else resolve(result);
      });
      socket.send(JSON.stringify({ id: callId, method, params, sessionId }));
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
    await send('Page.bringToFront');
    await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true });
      assert.equal(exceptionDetails, undefined, result.description);
      return result.value;
    };
    const key = async (key, code, windowsVirtualKeyCode) => {
      await send('Input.dispatchKeyEvent', {
        type: 'keyDown', key, code, windowsVirtualKeyCode, text: { ' ': ' ', Enter: '\r' }[key],
      });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
    };
    const activeButton = () => evaluate(`(() => {
      const frame = document.activeElement;
      const button = frame.contentDocument?.activeElement;
      return button?.matches('button') ? button.textContent.trim() : null;
    })()`);
    const tabTo = async (label) => {
      for (let i = 0; i < 10 && await activeButton() !== label; i++) await key('Tab', 'Tab', 9);
      assert.equal(await activeButton(), label, `Tab should focus a visible ${label} button`);
    };
    const touch = async (point, hold = 0) => {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      if (hold) await sleep(hold);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const state = () => evaluate(`(() => {
      const doc = document.querySelector('.phone iframe')?.contentDocument;
      const slide = doc?.querySelector('.slide[data-id]:not(.leaving)');
      const clock = doc?.querySelector('.seg.current i')?.getAnimations()[0];
      return slide && {
        id: slide.dataset.id, time: clock?.currentTime,
        duration: clock?.effect.getTiming().duration, playState: clock?.playState,
      };
    })()`);

    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    let loadingText;
    await eventually(async () => {
      loadingText = await evaluate('document.body?.innerText');
      return evaluate('!!document.querySelector(".phone iframe")?.contentDocument?.querySelector(".loading")');
    }, 'example wrap frame did not load').catch((error) => {
      error.message += `\nPage content: ${loadingText}`;
      throw error;
    });
    assert.equal(await evaluate(`(() => {
      const doc = document.querySelector('.phone iframe').contentDocument;
      return [...doc.querySelectorAll('button')].some((button) => button.getClientRects().length);
    })()`), false, 'no playback control should be available before the player loads');
    serveDemo();

    const playing = await eventually(async () => {
      const current = await state();
      return current?.id === 'intro' && current.time >= current.duration * 0.4 && current;
    }, 'example wrap did not autoplay', 9000);
    await tabTo('Pause preview');
    assert.equal(await evaluate(`(() => {
      const doc = document.activeElement.contentDocument;
      return [...doc.querySelectorAll('.chrome, .hint')].every((el) => doc.defaultView.getComputedStyle(el).display === 'none');
    })()`), true, 'the embed should still hide the chrome and hint');
    await key(' ', 'Space', 32);
    assert.equal(await activeButton(), 'Resume preview');
    const paused = await state();
    assert.equal(paused.id, playing.id);
    await key('Tab', 'Tab', 9);
    assert.notEqual(await activeButton(), 'Resume preview');
    await touch(await evaluate(`(() => {
      const { left, top } = document.querySelector('.phone iframe').getBoundingClientRect();
      return { x: left + 20, y: top + 110 };
    })()`), 300);
    await sleep(paused.duration);
    const stillPaused = await state();
    assert.equal(stillPaused.id, paused.id, 'focus changes and releasing a hold must not advance the slide');
    assert.equal(stillPaused.playState, 'paused');
    assert.ok(Math.abs(stillPaused.time - paused.time) < 20, 'the progress timer must stay paused');

    await tabTo('Resume preview');
    await key('Enter', 'Enter', 13);
    assert.equal(await activeButton(), 'Pause preview');
    const resumed = await state();
    assert.equal(resumed.id, paused.id);
    assert.ok(resumed.time >= stillPaused.time, 'resuming must not restart the slide');
    await eventually(async () => {
      const current = await state();
      return current && current.id !== paused.id;
    }, 'preview did not resume on its remaining timer', paused.duration - paused.time + 1000);

    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
    await evaluate(`document.querySelector('.phone iframe').src = '?w=demo&embed&slide=summary'`);
    const recap = await eventually(async () => {
      const current = await state();
      return current?.id === 'summary' && current;
    }, 'could not start at the recap');
    const controlCenter = await evaluate(`(() => {
      const frame = document.querySelector('.phone iframe');
      const button = frame.contentDocument.querySelector('#preview-pause');
      const { left, top } = frame.getBoundingClientRect();
      const { x, y, width, height } = button.getBoundingClientRect();
      return { x: left + x + width / 2, y: top + y + height / 2 };
    })()`);
    const previewLabel = () => evaluate('document.querySelector(".phone iframe").contentDocument.querySelector("#preview-pause").textContent');
    assert.equal(await previewLabel(), 'Pause preview');
    await touch(controlCenter);
    await eventually(async () => await previewLabel() === 'Resume preview', 'touch did not pause playback');
    await touch(controlCenter);
    await eventually(async () => await previewLabel() === 'Pause preview', 'touch did not resume playback');
    await eventually(async () => (await state())?.id === 'intro', 'the recap did not loop back to the intro', recap.duration + 1000);
  } catch (error) {
    if (browserLog) error.message += `\nChromium: ${browserLog}`;
    throw error;
  } finally {
    serveDemo();
    server.close();
    sessionId = undefined;
    if (socket?.readyState === WebSocket.OPEN) await send('Browser.close').catch(() => {});
    if (browser.exitCode === null) browser.kill();
    socket?.close();
    await finished;
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
