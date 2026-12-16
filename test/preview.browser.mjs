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

test('the example wrap pauses playback and motion, resumes, and loops by default', {
  skip: !chromePath && 'Set CHROME_PATH to run the browser smoke test',
}, async (t) => {
  let serveDemo;
  const demoReady = new Promise((resolve) => { serveDemo = resolve; });
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = pathname === '/' ? '/index.html' : pathname;
    if (!/^\/(?:index\.html|site\.config\.json|assets\/[\w/-]+\.(?:js|css)|data\/wraps\/(?:demo|prs-2026-04fe4d90)\.json)$/.test(file)) {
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
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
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

    const inPreview = (action) => evaluate(`(${action})(document.querySelector('.phone iframe').contentDocument)`);
    const startPreview = async (id, flags = '') => {
      const url = `?w=demo&embed&slide=${id}${flags}`;
      await evaluate(`document.querySelector('.phone iframe').src = ${JSON.stringify(url)}`);
      await eventually(async () =>
        await inPreview((doc) => doc.URL.split('?')[1]) === url.slice(1) && (await state())?.id === id,
      `could not open preview slide ${id}`);
    };
    const toggle = () => inPreview((doc) => doc.querySelector('#preview-pause').click());
    const count = () => inPreview((doc) => {
      const el = doc.querySelector('.slide:not(.leaving) [data-count]');
      return el && Number(el.textContent.replaceAll(',', ''));
    });

    await t.test('preview theme colors change on navigation, not on pause or resume', async () => {
      await startPreview('intro');
      const { initial, navigated, paused, resumed } = await inPreview((doc) => {
        const colors = () => [...doc.querySelectorAll('.backdrop, .player, .blob')]
          .map((el) => doc.defaultView.getComputedStyle(el).backgroundColor);
        const initial = colors();
        doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        const navigated = colors();
        const button = doc.querySelector('#preview-pause');
        button.click();
        const paused = colors();
        button.click();
        return { initial, navigated, paused, resumed: colors() };
      });
      assert.deepEqual(paused, navigated, 'pausing must not jump to the final theme colors');
      assert.deepEqual(resumed, navigated, 'resuming must not change the theme colors');
      assert.ok(navigated.every((color, i) => color !== initial[i]), 'navigation must apply the new colors immediately');
    });

    await t.test('an active count-up freezes and finishes on its remaining time', async () => {
      await startPreview('prs');
      const target = await inPreview((doc) => Number(doc.querySelector('[data-count]').dataset.count));
      await eventually(async () => {
        const value = await count();
        return value > 0 && value < target;
      }, 'the count-up did not start');
      await toggle();
      const partial = await count();
      await sleep(1700);
      assert.equal(await count(), partial, 'the count-up changed while paused');
      await toggle();
      await eventually(async () => {
        const value = await count();
        return value > partial && value < target;
      }, 'the count-up did not resume from its partial value');
      await eventually(async () => await count() === target, 'the count-up did not finish after resuming');
    });

    await t.test('the top commenter card keeps its height throughout the count-up', async () => {
      await startPreview('reviewers');
      await toggle();
      const measurements = await evaluate(`(() => {
        const frame = document.querySelector('.phone iframe');
        const card = frame.contentDocument.querySelectorAll('[data-id="reviewers"] .card')[1];
        const count = card.querySelector('[data-count]');
        const original = count.textContent;
        const widths = Array.from({ length: 31 }, (_, i) => 240 + 4 * i);
        try {
          return widths.map((width) => {
            frame.style.width = width + 'px';
            const viewport = frame.clientWidth;
            const heights = ['0', '8', '88', count.dataset.count].map((value) => {
              count.textContent = value;
              return card.querySelector('.p').offsetHeight;
            });
            return { viewport, heights };
          });
        } finally {
          frame.style.removeProperty('width');
          count.textContent = original;
        }
      })()`);
      for (const { viewport, heights } of measurements) {
        assert.equal(new Set(heights).size, 1, `count and label reflowed at ${viewport}px: ${heights.join(', ')}`);
      }
    });

    await t.test('bot totals align when only one card label wraps', async () => {
      await startPreview('robots', '&still');
      const measurements = await inPreview((doc) => {
        const frame = doc.defaultView.frameElement;
        const cards = [...doc.querySelectorAll('[data-id="robots"] .card')];
        try {
          return [260, 280, 300, 320, 360, 400].map((width) => {
            frame.style.width = width + 'px';
            const viewport = frame.clientWidth;
            const labels = cards.map((card) => card.querySelector('.label').offsetHeight);
            const tops = cards.map((card) => card.querySelector('.mid').getBoundingClientRect().top);
            return { viewport, labels, tops };
          });
        } finally {
          frame.style.removeProperty('width');
        }
      });
      assert.ok(measurements.some(({ labels: [left, right] }) => left < right), 'the comments label should wrap by itself at a narrow width');
      for (const { viewport, tops: [left, right] } of measurements) {
        assert.ok(Math.abs(left - right) < 1, `bot totals should align at ${viewport}px: ${left}, ${right}`);
      }
    });

    await t.test('typewriting freezes both partial text and the final caret hold', async () => {
      await startPreview('file-lines');
      const typed = () => inPreview((doc) => doc.querySelector('[data-type] .typed')?.textContent);
      const path = await inPreview((doc) => doc.querySelector('[data-type]').dataset.type);
      await eventually(async () => {
        const value = await typed();
        return value && value.length < path.length;
      }, 'the typewriter did not start');
      await toggle();
      const partial = await typed();
      await sleep(1700);
      assert.equal(await typed(), partial, 'the typewriter changed while paused');
      await toggle();
      await eventually(async () => await typed() === path, 'the typewriter did not finish typing after resuming');
      await toggle();
      await sleep(600);
      assert.equal(await typed(), path, 'the caret hold ended while paused');
      await toggle();
      await eventually(() => inPreview((doc) => Boolean(doc.querySelector('[data-type] .name'))),
        'the typewriter did not apply final styling after resuming');
    });

    await t.test('slide animations, confetti and its cleanup freeze and resume', async () => {
      await startPreview('intro');
      const motions = () => inPreview((doc) => {
        const slide = doc.querySelector('.slide[data-id="intro"]:not(.leaving)');
        return [slide, slide?.querySelector('.rise'), slide?.querySelector('.confetti i')].map((el) => {
          const animation = el?.getAnimations()[0];
          return animation && { state: animation.playState, time: animation.currentTime };
        });
      });
      await eventually(async () => (await motions()).every((motion) => motion?.time > 50),
        'the slide, entrance and confetti animations did not start');
      await toggle();
      const frozen = await motions();
      assert.ok(frozen.every((motion) => motion?.state === 'paused'), 'slide and confetti animations must pause');
      await sleep(5500);
      const afterWait = await motions();
      assert.ok(afterWait.every((motion, i) => motion && Math.abs(motion.time - frozen[i].time) < 20),
        'animation advanced or confetti was cleaned up while paused');
      await toggle();
      await eventually(async () => (await motions()).every((motion, i) => motion?.time > frozen[i].time),
        'the slide and confetti animations did not resume');
      await eventually(() => inPreview((doc) => !!doc.querySelector('.slide[data-id="intro"]:not(.leaving):not(:has(.confetti))')),
        'confetti was not cleaned up on the active slide after resuming', 5500);
    });

    const next = (doc) => doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    await t.test('leaving a slide cancels its effects and paused navigation still reveals content', async () => {
      await startPreview('prs');
      await eventually(async () => await count() > 0, 'the count-up did not start');
      const outgoingCount = await inPreview((doc) => {
        const el = doc.querySelector('[data-count]');
        doc.defaultView.outgoingCount = el;
        doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
        return el.textContent;
      });
      await toggle();
      await sleep(500);
      assert.equal(await inPreview((doc) => doc.defaultView.outgoingCount.isConnected), true,
        'the outgoing slide was removed before its paused exit could finish');
      await toggle();
      await eventually(() => inPreview((doc) => !doc.defaultView.outgoingCount.isConnected),
        'the outgoing slide was not removed');
      assert.equal(await inPreview((doc) => doc.defaultView.outgoingCount.textContent), outgoingCount,
        'the outgoing count-up kept running');
      await toggle();
      await inPreview(next);
      assert.equal((await state()).playState, 'paused', 'navigating must not resume the preview');
      assert.equal(await inPreview((doc) => {
        const slide = doc.querySelector('.slide[data-id]:not(.leaving)');
        return [...doc.querySelectorAll('.slide[data-id]')].length === 1
          && doc.defaultView.getComputedStyle(slide).opacity === '1'
          && doc.defaultView.getComputedStyle(slide.querySelector('.rise')).opacity === '1';
      }), true, 'navigating while paused must reveal the new slide without leaving the old one visible');
    });

    await t.test('still and reduced motion render complete content even when starting paused', async () => {
      const assertStill = async () => {
        assert.equal((await state()).playState, 'paused');
        assert.equal(await inPreview((doc) => {
          const slide = doc.querySelector('.slide[data-id]');
          const path = slide.querySelector('[data-type]');
          const total = slide.querySelector('[data-count]');
          return doc.defaultView.getComputedStyle(slide).opacity === '1'
            && path.textContent === path.dataset.type && path.querySelector('.name') !== null
            && Number(total.textContent.replaceAll(',', '')) === Number(total.dataset.count);
        }), true, 'still and reduced motion should reveal the count and path without animation');
      };
      await startPreview('file-lines', '&pause&still');
      await assertStill();
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await startPreview('file-lines', '&pause');
      await assertStill();
    });

    const recapOverflow = (doc) => {
      const { left, right, bottom } = doc.querySelector('#player').getBoundingClientRect();
      const chrome = doc.querySelector(doc.documentElement.classList.contains('embed') ? '#preview-pause' : '.chrome');
      const top = chrome.getBoundingClientRect().bottom;
      const recap = doc.querySelector('[data-id="summary"]');
      const card = recap.querySelector('.summary').getBoundingClientRect();
      const inside = (r, l, t, right, bottom) =>
        r.left >= l - 1 && r.top >= t - 1 && r.right <= right + 1 && r.bottom <= bottom + 1;
      const failed = [];
      for (const el of recap.querySelectorAll('.avatar, .grid > div, .actions button, p')) {
        const r = el.getBoundingClientRect();
        const label = el.textContent.trim() || 'avatar';
        if (!inside(r, left, top, right, bottom)) failed.push(`${label} outside the visible player`);
        if (el.closest('.summary') && !inside(r, card.left, card.top, card.right, card.bottom)) {
          failed.push(`${label} outside the recap card`);
        }
        for (const value of el.querySelectorAll('.k, .v')) {
          const text = doc.createRange();
          text.selectNodeContents(value);
          if (!inside(text.getBoundingClientRect(), r.left, r.top, r.right, r.bottom)) failed.push(`${value.textContent} clipped`);
        }
      }
      return failed;
    };

    await t.test('the recap keeps its avatars, stats and actions visible on narrow screens and after resize', async () => {
      const resize = (width, height) =>
        send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const base = `http://127.0.0.1:${server.address().port}/`;
      const openRecap = async (wrap) => {
        const url = `${base}?w=${wrap}&slide=summary&still&pause`;
        await send('Page.navigate', { url });
        await eventually(() => evaluate(`(() => {
          const recap = document.querySelector('[data-id="summary"]');
          return location.href === ${JSON.stringify(url)} && recap
            && recap.getAnimations({ subtree: true }).every((animation) => animation.playState === 'finished');
        })()`), `could not open ${wrap} recap`);
      };
      const overflow = () => evaluate(`(${recapOverflow})(document)`);

      await resize(300, 700);
      await openRecap('prs-2026-04fe4d90');
      assert.deepEqual(await overflow(), [], 'PRS recap at 300x700');
      await resize(568, 320);
      await eventually(async () => (await overflow()).length === 0, 'PRS recap clipped after resize to 568x320');

      await resize(1200, 900);
      await openRecap('demo');
      assert.deepEqual(await overflow(), [], 'demo recap at 1200x900');
      await resize(667, 375);
      await eventually(async () => (await overflow()).length === 0, 'demo recap clipped after resize to 667x375');

      await resize(320, 568);
      await send('Page.navigate', { url: base });
      await eventually(() => evaluate('!!document.querySelector(".phone iframe")'), 'homepage preview did not load');
      await startPreview('summary', '&still&pause');
      assert.deepEqual(await inPreview(recapOverflow), [], 'demo recap in the compact homepage preview');
      await resize(1200, 900);
    });

    await t.test('the standalone recap keeps its normal controls and complete progress', async () => {
      await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?w=demo&slide=summary` });
      await eventually(() => evaluate('!!document.querySelector(".slide[data-id=summary]")'), 'standalone recap did not load');
      assert.deepEqual(await evaluate(`({
        previewControlHidden: document.querySelector('#preview-pause').hidden,
        normalControlVisible: !!document.querySelector('#pause-btn').getClientRects().length,
        progressIsComplete: !document.querySelector('.seg:not(.done)'),
        isPlaying: !document.querySelector('.player').classList.contains('paused'),
      })`), { previewControlHidden: true, normalControlVisible: true, progressIsComplete: true, isPlaying: true });
    });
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
