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
  function step(text) { if (stepLine) stepLine.textContent = text; }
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
  const workerURL = new URL('vault-worker.js', base);
  const sessionBytes = crypto.getRandomValues(new Uint8Array(24));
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
    if (!window.isSecureContext || !crypto.subtle) {
      showError('이 브라우저에서는 링크를 열 수 없습니다.\nSafari 또는 Chrome에서 전체 링크를 열어 주세요.');
      return;
    }
    const fragment = new URLSearchParams(location.hash.slice(1));
    key = fragment.get('k');
    if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) {
      showError('전달받은 전체 링크로 열어 주세요.\n주소의 # 뒤에 있는 내용까지 필요합니다.');
      return;
    }
    const inApp = /KAKAOTALK|Instagram|FBAN|FBAV|FB_IAB|Line\/|NAVER\(inapp|DaumApps|everytimeApp|Whale\/.*inapp/i.test(navigator.userAgent);
    if (!navigator.serviceWorker || inApp || fragment.get('direct') === '1') {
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
    reader.addEventListener('load', () => { gate.hidden = true; reader.hidden = false; }, { once: true });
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
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  let fallbackState;

  async function fallbackDecrypt(cipher, name) {
    const response = await fetch(new URL(cipher, base), { cache: 'force-cache', credentials: 'omit' });
    if (!response.ok) throw new Error('FETCH');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 28) throw new Error('CIPHER');
    return crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.subarray(0, 12), tagLength: 128,
      additionalData: new TextEncoder().encode(`ARDONG-LINK-V1:${config.build}:${name}`)
    }, fallbackState.key, bytes.subarray(12));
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
    const page = URL.createObjectURL(new Blob(['<!doctype html>\n' + doc.documentElement.outerHTML], { type: 'text/html' }));
    reader.addEventListener('load', () => {
      gate.hidden = true; reader.hidden = false;
      const view = reader.contentDocument;
      view.addEventListener('click', event => {
        const a = event.target.closest && event.target.closest('a[data-vault-page]');
        if (!a) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        fallbackPage(a.getAttribute('data-vault-page'), a.getAttribute('data-vault-hash')).catch(fallbackFailed);
      }, true);
      fallbackPhotos(view);
      fallbackFonts(view).catch(() => {});
    }, { once: true });
    step('4/4 화면 여는 중');
    reader.src = page + (hash || '');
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
    step('1/4 설정 확인 중 (D)');
    if (!crypto.subtle) throw new Error('CRYPTO');
    if (!config) {
      const response = await fetch(new URL('config.json', base), { cache: 'no-store', credentials: 'omit' });
      if (!response.ok) throw new Error('CONFIG');
      config = await response.json();
    }
    const raw = Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/') + '='), c => c.charCodeAt(0));
    fallbackState = { blobs: new Map(), files: {}, fontRules: [] };
    fallbackState.key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    step('2/4 목차 여는 중');
    const manifest = JSON.parse(new TextDecoder().decode(await fallbackDecrypt(config.manifest, '__manifest__')));
    step('3/4 페이지 준비 중');
    fallbackState.files = manifest.files;
    const start = new URLSearchParams(location.hash.slice(1)).get('page');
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
