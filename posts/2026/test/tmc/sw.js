/* 内容门禁 Service Worker：只把解密后的内容返回给已通过手机验证的浏览器 */
'use strict';

var SALT = 'blog.zhangky.com/gate/v1';
var ITER = 150000;
var PREFIX = new URL(self.registration.scope).pathname;

var MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf'
};

var keyPromise = null;

function loadCode() {
  return new Promise(function (resolve) {
    var req;
    try {
      req = indexedDB.open('gate', 1);
    } catch (e) {
      resolve(null);
      return;
    }
    req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
    req.onsuccess = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains('kv')) { db.close(); resolve(null); return; }
      var r = db.transaction('kv', 'readonly').objectStore('kv').get('code');
      r.onsuccess = function () { db.close(); resolve(r.result || null); };
      r.onerror = function () { db.close(); resolve(null); };
    };
    req.onerror = function () { resolve(null); };
  });
}

function getKey() {
  if (!keyPromise) {
    keyPromise = (async function () {
      var code = await loadCode();
      if (!code) return null;
      var enc = new TextEncoder();
      var base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode(SALT), iterations: ITER, hash: 'SHA-256' },
        base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']
      );
    })().catch(function () { keyPromise = null; return null; });
  }
  return keyPromise;
}

function extOf(p) {
  var i = p.lastIndexOf('.');
  return i < 0 ? '' : p.slice(i).toLowerCase();
}

async function respond(rel, req) {
  var key = await getKey();
  if (!key) return fetch(req); // 未解锁：交给静态服务器（只会拿到验证页）
  var url = self.registration.scope + '_vault/' + rel + '.enc';
  var res;
  try {
    res = await fetch(url);
  } catch (e) {
    return fetch(req);
  }
  if (!res.ok) return fetch(req);
  var buf = await res.arrayBuffer();
  if (buf.byteLength < 13) return fetch(req);
  var iv = new Uint8Array(buf, 0, 12);
  var ct = new Uint8Array(buf, 12);
  var plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, ct);
  } catch (e) {
    keyPromise = null; // 口令失效，下次重新读取
    return fetch(req);
  }
  return new Response(plain, {
    status: 200,
    headers: {
      'Content-Type': MIME[extOf(rel)] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    }
  });
}

self.addEventListener('install', function (e) {
  e.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', function (e) {
  e.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf(PREFIX) !== 0) return;
  var rel = url.pathname.slice(PREFIX.length);
  if (rel.indexOf('__gate/') === 0 || rel.indexOf('_vault/') === 0 || rel === 'sw.js') return;
  if (rel === '' || rel.charAt(rel.length - 1) === '/') rel += 'index.html';
  event.respondWith(respond(rel, req));
});
