(() => {
  'use strict';

  const gate = document.getElementById('gate');
  const heading = document.getElementById('heading');
  const status = document.getElementById('status');
  const retry = document.getElementById('retry');
  const reader = document.getElementById('reader');
  const stepLine = document.getElementById('step');
  const helpLine = document.getElementById('help');
  const external = document.getElementById('external');
  const ua = navigator.userAgent;
  const startedAt = Date.now();
  let stepText = '', noteText = '';
  function paintStep() { if (stepLine) stepLine.textContent = stepText + (noteText ? ' · ' + noteText : '') + ' · ' + Math.round((Date.now() - startedAt) / 1000) + 's'; }
  function step(text) { stepText = text; noteText = ''; paintStep(); }
  function note(text) { noteText = text; paintStep(); }
  const ticker = setInterval(() => { if (gate.hidden) clearInterval(ticker); else paintStep(); }, 1000);
  function offerExternal() {
    if (!external || !helpLine) return;
    const here = location.href;
    if (/KAKAOTALK/i.test(ua)) {
      external.href = 'kakaotalk://web/openExternal?url=' + encodeURIComponent(here);
      external.hidden = false;
      helpLine.textContent = '오래 걸리면 아래 버튼으로 기본 브라우저에서 열어 주세요.';
    } else if (/Android/i.test(ua)) {
      external.href = 'intent://' + here.replace(/^https?:\/\//, '') + '#Intent;scheme=https;package=com.android.chrome;end';
      external.hidden = false;
      helpLine.textContent = '오래 걸리면 아래 버튼으로 Chrome에서 열어 주세요.';
    } else {
      helpLine.textContent = '오래 걸리면 오른쪽 위(또는 아래) ··· 메뉴에서\n‘외부 브라우저로 열기’ 또는 ‘Safari로 열기’를 눌러 주세요.';
    }
    helpLine.hidden = false;
  }
  setTimeout(() => { if (!gate.hidden) offerExternal(); }, 12000);
  const base = new URL('./', location.href);
  // Anonymous open counter: one GoatCounter pixel per opened magazine. Only the edition
  // name is sent; the key stays in the URL fragment and this page sends no referrer.
  let counted = false;
  function countOpen() {
    if (counted) return;
    counted = true;
    try {
      const edition = location.hostname !== 'ahra-do.github.io' ? '/test' : (/\/ig\/$/.test(base.pathname) ? '/ig' : '/main');
      new Image().src = 'https://ardong.goatcounter.com/count?p=' + encodeURIComponent(edition) + '&rnd=' + Math.random().toString(36).slice(2);
    } catch (_) {}
  }
  const workerURL = new URL('vault-worker.js', base);
  const sessionBytes = crypto.getRandomValues(new Uint8Array(24));
  const STORE_KEY = 'ardong-key:' + base.pathname;
  const session = base64url(sessionBytes);
  const navigationProof = base64url(crypto.getRandomValues(new Uint8Array(24)));
  const pendingProofs = new Set([navigationProof]);
  const allowedClients = new Set();
  const bridgeTokens = new Set();
  let registration;
  let config;
  let key;

  function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  function showError(message) {
    offerExternal();
    heading.textContent = '링크를 열 수 없습니다';
    status.textContent = message;
    retry.hidden = false;
    gate.hidden = false;
    reader.hidden = true;
  }

  function isCurrentWorker(worker) {
    return worker && worker.scriptURL === workerURL.href && registration &&
      (worker === registration.active || worker === navigator.serviceWorker.controller);
  }

  navigator.serviceWorker?.addEventListener('message', event => {
    const message = event.data;
    const port = event.ports[0];
    if (!port || !isCurrentWorker(event.source) || !key || !config) return;
    if (message?.type === 'ARDONG_LINK_CLIENT_BOUND' && message.session === session && message.build === config.build) {
      const allowed = pendingProofs.has(message.proof) || allowedClients.has(message.fromClientId);
      if (allowed && typeof message.clientId === 'string' && message.clientId) {
        allowedClients.add(message.clientId);
        if (typeof message.bridge === 'string' && /^[A-Za-z0-9_-]{32}$/.test(message.bridge)) bridgeTokens.add(message.bridge);
        pendingProofs.delete(message.proof);
        port.postMessage({ ok: true });
      } else port.postMessage({ ok: false });
      port.close();
      return;
    }
    if (message?.type !== 'ARDONG_LINK_KEY_REQUEST') return;
    const allowed = allowedClients.has(message.clientId) || pendingProofs.has(message.proof);
    if (!allowed || message.session !== session || message.build !== config.build) {
      port.postMessage({ type: 'ARDONG_LINK_KEY_UNAVAILABLE' });
      port.close();
      return;
    }
    port.postMessage({ type: 'ARDONG_LINK_KEY_RESPONSE', session, build: config.build, key, clients: [...allowedClients], proofs: [...pendingProofs] });
    port.close();
  });

  window.addEventListener('message', async event => {
    const message = event.data;
    const port = event.ports[0];
    if (!port || event.origin !== base.origin || message?.type !== 'ARDONG_LINK_NAV_REQUEST' ||
        message.session !== session || !bridgeTokens.has(message.bridge)) return;
    let proof;
    try {
      const target = new URL(message.url);
      if (target.origin !== base.origin || !target.pathname.startsWith(`${base.pathname}reader/${session}/`)) throw new Error('URL');
      proof = base64url(crypto.getRandomValues(new Uint8Array(24)));
      pendingProofs.add(proof);
      await unlock();
      target.searchParams.set('open', proof);
      port.postMessage({ ok: true, url: target.href });
    } catch (_) {
      pendingProofs.delete(proof);
      port.postMessage({ ok: false });
    } finally { port.close(); }
  });

  function callWorker(worker, message, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => {
        channel.port1.close();
        reject(new Error('TIMEOUT'));
      }, timeout);
      channel.port1.onmessage = event => {
        clearTimeout(timer);
        channel.port1.close();
        if (event.data?.ok) resolve(event.data);
        else reject(new Error('LOCKED'));
      };
      try { worker.postMessage(message, [channel.port2]); }
      catch (error) { clearTimeout(timer); channel.port1.close(); reject(error); }
    });
  }

  async function unlock() {
    const worker = navigator.serviceWorker.controller || registration.active;
    if (!isCurrentWorker(worker)) throw new Error('WORKER');
    return callWorker(worker, { type: 'ARDONG_LINK_UNLOCK', session, build: config.build, key, clients: [...allowedClients], proofs: [...pendingProofs] });
  }

  async function controlled() {
    if (navigator.serviceWorker.controller?.scriptURL === workerURL.href) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('CONTROL')); }, 20000);
      function changed() {
        if (navigator.serviceWorker.controller?.scriptURL === workerURL.href) { cleanup(); resolve(); }
      }
      function cleanup() {
        clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('controllerchange', changed);
      }
      navigator.serviceWorker.addEventListener('controllerchange', changed);
      changed();
    });
  }

  async function start() {
    if (!window.isSecureContext && !(window.crypto && crypto.getRandomValues)) {
      showError('이 브라우저에서는 링크를 열 수 없습니다.\nSafari 또는 Chrome에서 전체 링크를 열어 주세요.');
      return;
    }
    const fragment = new URLSearchParams(location.hash.slice(1));
    key = fragment.get('k');
    let storedKey = false;
    if (!key) { try { key = sessionStorage.getItem(STORE_KEY); storedKey = !!key; } catch (_) {} }
    if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) {
      showError('전달받은 전체 링크로 열어 주세요.\n주소의 # 뒤에 있는 내용까지 필요합니다.');
      return;
    }
    const inApp = /KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|Line\/|NAVER\(inapp|DaumApps|everytimeApp|Whale\/.*inapp/i.test(navigator.userAgent);
    if (!navigator.serviceWorker || !window.crypto || !crypto.subtle || inApp || storedKey || fragment.get('direct') === '1') {
      try { await startWithoutWorker(); } catch (error) { fallbackFailed(error); }
      return;
    }
    step('1/4 준비 중 (W)');
    const response = await fetch(new URL('config.json', base), { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) throw new Error('CONFIG');
    config = await response.json();
    if (config.version !== 1 || typeof config.build !== 'string') throw new Error('CONFIG');
    const within = (promise, ms) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('SLOW')), ms))]);
    registration = await within(navigator.serviceWorker.register(workerURL, { scope: base.pathname, updateViaCache: 'none' }), 8000);
    await within(navigator.serviceWorker.ready, 8000);
    await within(controlled(), 8000);
    const result = await unlock();
    const entry = result.entry;
    if (typeof entry !== 'string' || entry.startsWith('/') || entry.includes('..') || /[?#\\]/.test(entry)) throw new Error('ENTRY');
    reader.addEventListener('load', () => { gate.hidden = true; reader.hidden = false; countOpen(); }, { once: true });
    const entryURL = new URL(`reader/${session}/${entry.split('/').map(encodeURIComponent).join('/')}`, base);
    entryURL.searchParams.set('open', navigationProof);
    reader.src = entryURL.href;
    setTimeout(() => {
      if (!gate.hidden) showError('콘텐츠를 불러오지 못했습니다.\n연결을 확인한 뒤 다시 열어 주세요.');
    }, 45000);
  }


  // ---- Fallback for in-app browsers (KakaoTalk, Instagram, ...) -----------------
  // Their web views have no service workers, so decrypt in this page instead and
  // show the magazine from blob: URLs. Photos are decrypted progressively,
  // visible pages first.
  // Minimal AES-256 (encrypt direction) + GCM counter-mode decryption, used only
  // when the browser's WebCrypto never answers (seen in some iOS in-app browsers).
  const JsAes = (() => {
    const S = new Uint8Array(256), T0 = new Uint32Array(256), T1 = new Uint32Array(256), T2 = new Uint32Array(256), T3 = new Uint32Array(256);
    const rotl8 = (x, n) => ((x << n) | (x >>> (8 - n))) & 0xff;
    let p = 1, q = 1;
    do {
      p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
      q ^= q << 1; q ^= q << 2; q ^= q << 4; q &= 0xff; if (q & 0x80) q ^= 0x09;
      S[p] = (q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4) ^ 0x63) & 0xff;
    } while (p !== 1);
    S[0] = 0x63;
    for (let a = 0; a < 256; a++) {
      const s = S[a], s2 = ((s << 1) ^ (s & 0x80 ? 0x1b : 0)) & 0xff, s3 = s2 ^ s;
      const t = ((s2 << 24) | (s << 16) | (s << 8) | s3) >>> 0;
      T0[a] = t; T1[a] = ((t >>> 8) | (t << 24)) >>> 0; T2[a] = ((t >>> 16) | (t << 16)) >>> 0; T3[a] = ((t >>> 24) | (t << 8)) >>> 0;
    }
    function expand(key) {
      const w = new Uint32Array(60);
      for (let i = 0; i < 8; i++) w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
      let rcon = 1;
      for (let i = 8; i < 60; i++) {
        let t = w[i - 1];
        if (i % 8 === 0) {
          t = ((t << 8) | (t >>> 24)) >>> 0;
          t = ((S[t >>> 24] << 24) | (S[(t >>> 16) & 255] << 16) | (S[(t >>> 8) & 255] << 8) | S[t & 255]) >>> 0;
          t = (t ^ (rcon << 24)) >>> 0; rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x1b : 0)) & 0xff;
        } else if (i % 8 === 4) {
          t = ((S[t >>> 24] << 24) | (S[(t >>> 16) & 255] << 16) | (S[(t >>> 8) & 255] << 8) | S[t & 255]) >>> 0;
        }
        w[i] = (w[i - 8] ^ t) >>> 0;
      }
      return w;
    }
    function block(w, i0, i1, i2, i3, out) {
      let s0 = i0 ^ w[0], s1 = i1 ^ w[1], s2 = i2 ^ w[2], s3 = i3 ^ w[3];
      for (let r = 1; r < 14; r++) {
        const k = 4 * r;
        const t0 = T0[s0 >>> 24] ^ T1[(s1 >>> 16) & 255] ^ T2[(s2 >>> 8) & 255] ^ T3[s3 & 255] ^ w[k];
        const t1 = T0[s1 >>> 24] ^ T1[(s2 >>> 16) & 255] ^ T2[(s3 >>> 8) & 255] ^ T3[s0 & 255] ^ w[k + 1];
        const t2 = T0[s2 >>> 24] ^ T1[(s3 >>> 16) & 255] ^ T2[(s0 >>> 8) & 255] ^ T3[s1 & 255] ^ w[k + 2];
        const t3 = T0[s3 >>> 24] ^ T1[(s0 >>> 16) & 255] ^ T2[(s1 >>> 8) & 255] ^ T3[s2 & 255] ^ w[k + 3];
        s0 = t0; s1 = t1; s2 = t2; s3 = t3;
      }
      out[0] = ((S[s0 >>> 24] << 24) | (S[(s1 >>> 16) & 255] << 16) | (S[(s2 >>> 8) & 255] << 8) | S[s3 & 255]) ^ w[56];
      out[1] = ((S[s1 >>> 24] << 24) | (S[(s2 >>> 16) & 255] << 16) | (S[(s3 >>> 8) & 255] << 8) | S[s0 & 255]) ^ w[57];
      out[2] = ((S[s2 >>> 24] << 24) | (S[(s3 >>> 16) & 255] << 16) | (S[(s0 >>> 8) & 255] << 8) | S[s1 & 255]) ^ w[58];
      out[3] = ((S[s3 >>> 24] << 24) | (S[(s0 >>> 16) & 255] << 16) | (S[(s1 >>> 8) & 255] << 8) | S[s2 & 255]) ^ w[59];
    }
    // bytes = nonce(12) || ciphertext || tag(16); returns the plaintext ArrayBuffer (tag not checked).
    function gcmDecrypt(w, bytes) {
      const n = bytes.subarray(0, 12), data = bytes.subarray(12, bytes.length - 16), out = new Uint8Array(data.length);
      const i0 = ((n[0] << 24) | (n[1] << 16) | (n[2] << 8) | n[3]) >>> 0, i1 = ((n[4] << 24) | (n[5] << 16) | (n[6] << 8) | n[7]) >>> 0, i2 = ((n[8] << 24) | (n[9] << 16) | (n[10] << 8) | n[11]) >>> 0;
      const ks = new Int32Array(4);
      for (let off = 0, ctr = 2; off < data.length; off += 16, ctr++) {
        block(w, i0, i1, i2, ctr >>> 0, ks);
        const end = Math.min(16, data.length - off);
        for (let j = 0; j < end; j++) out[off + j] = data[off + j] ^ ((ks[j >> 2] >>> (24 - 8 * (j & 3))) & 0xff);
      }
      return out.buffer;
    }
    return { expand, gcmDecrypt };
  })();

  function within(promise, ms, code) {
    return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(code || 'SLOW')), ms))]);
  }

  function xhrBytes(url) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url);
      xhr.responseType = 'arraybuffer';
      xhr.timeout = 12000;
      note('X ' + url.split('/').pop().slice(0, 14));
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve(new Uint8Array(xhr.response)) : reject(new Error('HTTP' + xhr.status));
      xhr.onerror = () => reject(new Error('NET-XHR'));
      xhr.ontimeout = () => reject(new Error('TIMEOUT-XHR'));
      xhr.send();
    });
  }

  async function getBytes(relative) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) note('재시도 ' + attempt);
      try { return await getBytesOnce(relative); }
      catch (error) {
        lastError = error;
        if (/^HTTP4/.test(error.message)) break;
        await new Promise(resolve => setTimeout(resolve, 800 * (attempt + 1)));
      }
    }
    throw lastError;
  }

  async function getBytesOnce(relative) {
    const url = new URL(relative, base).href;
    if (fallbackState.useXhr) return xhrBytes(url);
    try {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = setTimeout(() => controller && controller.abort(), 8000);
      note('F ' + url.split('/').pop().slice(0, 14));
      const response = await within(fetch(url, { credentials: 'omit', signal: controller ? controller.signal : undefined }), 9000, 'TIMEOUT-FETCH');
      clearTimeout(timer);
      note('F 응답 ' + response.status);
      if (!response.ok) throw new Error('HTTP' + response.status);
      const bytes = new Uint8Array(await within(response.arrayBuffer(), 20000, 'TIMEOUT-BODY'));
      note('F 받음 ' + bytes.length);
      return bytes;
    } catch (error) {
      if (/^HTTP/.test(error.message)) throw error;
      note('F 실패 ' + (error.message || error.name));
      fallbackState.useXhr = true;
      return xhrBytes(url);
    }
  }

  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  let fallbackState;

  async function fallbackDecrypt(cipher, name) {
    const bytes = await getBytes(cipher);
    if (bytes.length < 28) throw new Error('CIPHER');
    if (!fallbackState.jsKey) {
      try {
        return await within(crypto.subtle.decrypt({
          name: 'AES-GCM', iv: bytes.subarray(0, 12), tagLength: 128,
          additionalData: new TextEncoder().encode(`ARDONG-LINK-V1:${config.build}:${name}`)
        }, fallbackState.key, bytes.subarray(12)), 8000, 'SLOW-CRYPTO');
      } catch (error) {
        if (error.message !== 'SLOW-CRYPTO') throw error;
        fallbackState.jsKey = JsAes.expand(fallbackState.raw);
      }
    }
    return JsAes.gcmDecrypt(fallbackState.jsKey, bytes);
  }

  function fallbackResolve(fromPath, ref) {
    if (!ref || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
    try {
      const url = new URL(ref, 'https://vault.invalid/' + fromPath);
      if (url.origin !== 'https://vault.invalid') return null;
      const path = decodeURIComponent(url.pathname.slice(1));
      return Object.prototype.hasOwnProperty.call(fallbackState.files, path) ? { path, hash: url.hash } : null;
    } catch (_) { return null; }
  }

  async function fallbackBlob(path) {
    const cached = fallbackState.blobs.get(path);
    if (cached) return cached;
    const promise = (async () => {
      const file = fallbackState.files[path];
      let body = await fallbackDecrypt(file.cipher, path);
      if (file.mime.startsWith('text/css')) {
        let css = new TextDecoder().decode(body);
        css = css.replace(/@font-face\s*\{[^}]*\}/g, rule => { fallbackState.fontRules.push({ rule, from: path }); return ''; });
        const refs = [...new Set([...css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)].map(m => m[1]))];
        for (const ref of refs) {
          const target = fallbackResolve(path, ref);
          if (target) css = css.split(ref).join(await fallbackBlob(target.path));
        }
        body = css;
      }
      return URL.createObjectURL(new Blob([body], { type: file.mime }));
    })();
    fallbackState.blobs.set(path, promise);
    return promise;
  }

  async function fallbackPage(path, hash) {
    const file = fallbackState.files[path];
    const html = new TextDecoder().decode(await fallbackDecrypt(file.cipher, path));
    const doc = new DOMParser().parseFromString(html, 'text/html');
    await Promise.all([...doc.querySelectorAll('link[href], script[src]')].map(async node => {
      const attr = node.hasAttribute('src') ? 'src' : 'href';
      const target = fallbackResolve(path, node.getAttribute(attr));
      if (target) node.setAttribute(attr, await fallbackBlob(target.path));
    }));
    for (const img of doc.querySelectorAll('img[src]')) {
      const target = fallbackResolve(path, img.getAttribute('src'));
      if (!target) continue;
      img.setAttribute('data-vault', target.path);
      img.setAttribute('src', BLANK);
      img.removeAttribute('loading');
    }
    for (const a of doc.querySelectorAll('a[href]')) {
      const target = fallbackResolve(path, a.getAttribute('href'));
      if (target && fallbackState.files[target.path].mime.startsWith('text/html')) {
        a.setAttribute('data-vault-page', target.path);
        a.setAttribute('data-vault-hash', target.hash || '');
      }
    }
    // Write the magazine straight into this page. Some in-app browsers (KakaoTalk on
    // iOS) refuse to load blob: documents in frames, so no iframe is used here.
    step('4/4 화면 여는 중');
    try { sessionStorage.setItem(STORE_KEY, key); } catch (_) {}
    gate.hidden = true;
    if (typeof hash === 'string') history.replaceState(null, '', location.pathname + location.search + (hash || ''));
    document.open();
    document.write('<!doctype html>\n' + doc.documentElement.outerHTML);
    document.close();
    countOpen();
    const view = document;
    view.addEventListener('click', event => {
      const a = event.target.closest && event.target.closest('a[data-vault-page]');
      if (!a) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      fallbackPage(a.getAttribute('data-vault-page'), a.getAttribute('data-vault-hash')).catch(() => {});
    }, true);
    fallbackPhotos(view);
    fallbackFonts(view).catch(() => {});
  }

  function fallbackPhotos(view) {
    const pending = new Set(view.querySelectorAll('img[data-vault]'));
    const generation = fallbackState.generation = (fallbackState.generation || 0) + 1;
    function pick() {
      for (const img of pending) if (img.getClientRects().length) { pending.delete(img); return img; }
      const first = pending.values().next().value;
      if (first) pending.delete(first);
      return first;
    }
    async function run() {
      for (let img = pick(); img && generation === fallbackState.generation; img = pick()) {
        try { img.src = await fallbackBlob(img.getAttribute('data-vault')); } catch (_) {}
      }
    }
    for (let i = 0; i < 4; i++) run();
  }

  function fontRangeUsed(rule, used) {
    const match = /unicode-range\s*:\s*([^;}]+)/i.exec(rule);
    if (!match) return true;
    return match[1].split(',').some(part => {
      const token = part.trim().replace(/^u\+/i, '');
      let [lo, hi] = token.split('-');
      if (hi === undefined) { hi = lo.replace(/\?/g, 'F'); lo = lo.replace(/\?/g, '0'); }
      const a = parseInt(lo, 16), b = parseInt(hi, 16);
      if (Number.isNaN(a) || Number.isNaN(b)) return true;
      for (const code of used) if (code >= a && code <= b) return true;
      return false;
    });
  }

  async function fallbackFonts(view) {
    const used = new Set();
    for (const ch of (view.body ? view.body.textContent : '')) used.add(ch.codePointAt(0));
    const needed = fallbackState.fontRules.filter(item => !item.done && fontRangeUsed(item.rule, used));
    let next = 0;
    async function work() {
      while (next < needed.length) {
        const item = needed[next++];
        let rule = item.rule;
        for (const m of [...rule.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)]) {
          const target = fallbackResolve(item.from, m[1]);
          if (target) rule = rule.split(m[1]).join(await fallbackBlob(target.path));
        }
        item.resolved = rule; item.done = true;
      }
    }
    await Promise.all(Array.from({ length: 6 }, work));
    const style = view.createElement('style');
    style.textContent = fallbackState.fontRules.filter(item => item.resolved).map(item => item.resolved).join('\n');
    view.head.appendChild(style);
  }

  function fallbackFailed(error) {
    showError('콘텐츠를 불러오지 못했습니다.\n연결을 확인한 뒤 다시 열어 주세요.');
    step('오류: ' + ((error && (error.message || error.name)) || '알 수 없음'));
  }

  async function startWithoutWorker() {
    fallbackState = { blobs: new Map(), files: {}, fontRules: [] };
    step('1/4 설정 받는 중 (D)');
    if (!config) config = JSON.parse(new TextDecoder().decode(await getBytes('config.json?t=' + Date.now())));
    step('1/4 열쇠 준비 중 (D' + (fallbackState.useXhr ? 'X' : '') + ')');
    const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
    fallbackState.raw = raw;
    try {
      if (!window.crypto || !crypto.subtle || /(^|&)js=1(&|$)/.test(location.hash.slice(1))) throw new Error('SLOW-CRYPTO');
      fallbackState.key = await within(crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']), 4000, 'SLOW-CRYPTO');
    } catch (_) {
      fallbackState.jsKey = JsAes.expand(raw);
    }
    step('2/4 목차 여는 중 (D' + (fallbackState.useXhr ? 'X' : '') + (fallbackState.jsKey ? 'J' : '') + ')');
    const manifest = JSON.parse(new TextDecoder().decode(await fallbackDecrypt(config.manifest, '__manifest__')));
    step('3/4 페이지 준비 중');
    fallbackState.files = manifest.files;
    const params = new URLSearchParams(location.hash.slice(1));
    let start = params.get('page');
    if (!start && !params.get('k') && /^#[A-Za-z0-9_-]{1,40}$/.test(location.hash)) start = location.hash.slice(1);
    await fallbackPage(manifest.entry || 'index.html', start && /^[A-Za-z0-9_-]{1,40}$/.test(start) ? '#' + start : '');
  }

  retry.addEventListener('click', () => location.reload());
  window.addEventListener('pageshow', event => {
    if (event.persisted && key && config && registration) unlock().catch(() => {});
  });
  navigator.serviceWorker?.addEventListener('controllerchange', () => {
    if (key && config && registration && reader.hasAttribute('src')) unlock().catch(() => {});
  });
  start().catch(() => {
    // If the service-worker path fails, try decrypting directly in this page once.
    if (key && !fallbackState) startWithoutWorker().catch(fallbackFailed);
    else showError('전체 링크와 인터넷 연결을 확인한 뒤 다시 열어 주세요.');
  });
})();
