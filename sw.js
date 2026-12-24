/* 家計簿 Service Worker（v0.3.28）
   目的: 通信がなくてもアプリを起動できるようにする（オフライン起動）。
   取得方針は network-first:
     オンライン … 常にサーバの最新を取りに行き、取れたらキャッシュも更新する（新しい版は今までどおり次回起動で届く）
     オフライン … ネットワークが取れなかった時だけ、キャッシュから返す
   公開時は index.html と同じ場所に置くこと（スコープはこのファイルのあるフォルダ）。
   版を上げる時は VERSION も同じ版数に更新する（古いキャッシュは有効化時に消える）。 */
"use strict";

var VERSION = "v0.3.29";
var CACHE_PREFIX = "kakeibo-";
var CACHE_NAME = CACHE_PREFIX + VERSION;
/* アプリ本体。取れなければインストールを失敗させる（本体なしでは意味がないため） */
var CORE = ["./", "./index.html"];
/* アイコン。取れたら一緒に持つ。失敗しても起動は妨げない */
var OPTIONAL = ["./apple-touch-icon.png"];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      /* cache:"reload" で HTTP キャッシュを通さず、サーバの最新を持つ */
      return cache.addAll(CORE.map(function (u) { return new Request(u, { cache: "reload" }); }))
        .then(function () {
          return Promise.all(OPTIONAL.map(function (u) {
            return cache.add(new Request(u, { cache: "reload" })).catch(function () {});
          }));
        });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      /* 古い版のキャッシュを消す（このアプリのキャッシュ名だけを対象にする） */
      return Promise.all(keys.map(function (k) {
        if (k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE_NAME) return caches.delete(k);
        return null;
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function putCache(req, res) {
  try {
    var copy = res.clone();
    caches.open(CACHE_NAME).then(function (cache) { return cache.put(req, copy); }).catch(function () {});
  } catch (e) { /* キャッシュ更新の失敗は起動を妨げない */ }
}

/* ネットワーク応答を待つ上限（ミリ秒）。超えたらキャッシュから返す */
var NETWORK_TIMEOUT = 3000;

/* キャッシュから返す。無ければ fallback（ネットワーク応答があればそれ）を返す */
function fromCache(req, netRes) {
  return caches.match(req, { ignoreSearch: true }).then(function (hit) {
    if (hit) return hit;
    if (netRes) return netRes; /* キャッシュにも無い時だけ、非okのネットワーク応答を返す */
    if (req.mode === "navigate") {
      /* ページ移動はアプリ本体（index.html）で代替する */
      return caches.match("./index.html").then(function (idx) {
        return idx || caches.match("./");
      }).then(function (page) { return page || Response.error(); });
    }
    return Response.error();
  });
}

/* network-first: まずネットワーク（3秒で打ち切り）。res.ok の応答だけ返してキャッシュも更新する。
   時間切れ・通信失敗・非ok（404／5xx 等）の時はキャッシュを優先し、キャッシュにも無い時だけネットワーク応答を返す */
function networkFirst(req) {
  var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
  var tmo = null;
  var timeoutP = new Promise(function (resolve, reject) {
    tmo = setTimeout(function () {
      try { if (ctl) ctl.abort(); } catch (e) { /* 打ち切りの失敗は無視 */ }
      reject(new Error("timeout"));
    }, NETWORK_TIMEOUT);
  });
  var opts = { cache: "no-store" };
  if (ctl) opts.signal = ctl.signal;
  return Promise.race([fetch(req, opts), timeoutP]).then(function (res) {
    clearTimeout(tmo);
    if (res && res.ok) {
      if (res.type === "basic") putCache(req, res);
      return res;
    }
    return fromCache(req, res);
  }).catch(function () {
    clearTimeout(tmo);
    return fromCache(req, null);
  });
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);
  /* 同じ場所のものだけ扱う。スプレッドシート同期（外部）の通信には触れない */
  if (url.origin !== self.location.origin) return;
  event.respondWith(networkFirst(req));
});
