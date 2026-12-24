// ManaFold web: the cloud database link for phone/PC sync (Firebase project manafold-2375e).
// None of these values is a password: the database rules do the protecting.
(function () {
  var FB = "https://www.gstatic.com/firebasejs/10.14.1/";
  var cfg = {
    apiKey: "AIzaSyCyJbxgt9yP1GP37QsCR3Yvn82tHrEnCe0",
    authDomain: "manafold-2375e.firebaseapp.com",
    databaseURL: "https://manafold-2375e-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "manafold-2375e",
    appId: "1:991091617071:web:9a311a37b95df664ad05da"
  };
  var ready = null;
  function fb() {
    if (!ready) ready = Promise.all([import(FB + "firebase-app.js"), import(FB + "firebase-auth.js"), import(FB + "firebase-database.js")])
      .then(function (m) {
        var app = m[0].initializeApp(cfg, "vault");
        var auth = m[1].getAuth(app);
        return auth.authStateReady().then(function () { return { au: m[1], d: m[2], auth: auth, db: m[2].getDatabase(app) }; });
      });
    return ready;
  }
  var listeners = {}, queue = [];
  // Big things (the collection) live in IndexedDB: localStorage is only about 5 MB, far too small for 25,000 cards.
  var dbp = null;
  function idb() {
    if (!dbp) dbp = new Promise(function (res, rej) {
      var r = indexedDB.open("manafold", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("kv"); };
      r.onsuccess = function () { r.result.onclose = function () { dbp = null; }; res(r.result); };
      r.onerror = function () { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  window.mfIdb = {
    get: function (k) {
      return idb().then(function (db) {
        return new Promise(function (res) {
          var q = db.transaction("kv").objectStore("kv").get(k);
          q.onsuccess = function () { res(q.result == null ? "" : String(q.result)); };
          q.onerror = function () { res(""); };
        });
      }).catch(function () { return ""; });
    },
    put: function (k, v) { return track(putRaw(k, v)); }
  };
  function putRaw(k, v) {
    return idb().then(function (db) {
      return new Promise(function (res) {
        var tx = db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(v, k);
        tx.oncomplete = function () { res("ok"); };
        tx.onerror = function () { res("ERR"); };
        tx.onabort = function () { res("ERR"); };
      });
    }).catch(function () { return "ERR"; });
  }
  // What the app shows as "Saved on this PC": writes in flight, the last good save, and whether the browser refused one.
  var st = { pending: 0, saved: 0, err: "", used: 0, quota: 0, persisted: false };
  function track(p) {
    st.pending++;
    return p.then(function (r) { st.pending--; if (r === "ok") { st.saved = Date.now(); st.err = ""; } else st.err = "write"; return r; });
  }
  function estimate() {
    try { navigator.storage.estimate().then(function (e) { st.used = e.usage || 0; st.quota = e.quota || 0; }); } catch (e) {}
  }
  // Everything small (settings, decks, nights, drafts...) is kept in memory and written to IndexedDB, which has room; localStorage is only the fallback.
  var mem = {}, queue2 = {}, timer = null, mode = "idb";
  function flush() {
    timer = null;
    var q = queue2; queue2 = {};
    var keys = Object.keys(q); if (!keys.length) return;
    st.pending++;
    idb().then(function (db) {
      return new Promise(function (res) {
        var tx = db.transaction("kv", "readwrite"), os = tx.objectStore("kv");
        keys.forEach(function (k) { if (q[k] === null) os.delete("t:" + k); else os.put(q[k], "t:" + k); });
        tx.oncomplete = function () { res("ok"); };
        tx.onerror = function () { res("ERR"); };
        tx.onabort = function () { res("ERR"); };
      });
    }).catch(function () { return "ERR"; }).then(function (r) {
      st.pending--;
      if (r === "ok") { st.saved = Date.now(); st.err = ""; estimate(); }
      else { st.err = "write"; keys.forEach(function (k) { if (q[k] !== null && !(k in queue2)) { try { localStorage.setItem(k, q[k]); } catch (e) {} } }); }
    });
  }
  function queueWrite(k, v) { queue2[k] = v; if (!timer) timer = setTimeout(flush, 250); }
  window.addEventListener("pagehide", function () { if (timer) { clearTimeout(timer); flush(); } });
  window.mfStore = {
    init: function () {
      try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then(function (p) { st.persisted = !!p; }); } catch (e) {}
      estimate();
      return idb().then(function (db) {
        return new Promise(function (res) {
          var q = db.transaction("kv").objectStore("kv").openCursor(IDBKeyRange.bound("t:", "t:\uffff"));
          q.onsuccess = function () { var c = q.result; if (c) { mem[c.key.slice(2)] = String(c.value); c.continue(); } else res(); };
          q.onerror = function () { res(); };
        });
      }).then(function () {
        // Move anything an older version kept in localStorage across, and only remove it once it is safely in IndexedDB.
        var moved = [];
        try {
          for (var i = 0; i < localStorage.length; i++) {
            var k = localStorage.key(i);
            if (k.indexOf("manafold.") === 0 && !(k in mem)) moved.push(k);
          }
        } catch (e) {}
        return Promise.all(moved.map(function (k) {
          var v = null; try { v = localStorage.getItem(k); } catch (e) {}
          if (v === null) return null;
          mem[k] = v;
          return putRaw("t:" + k, v).then(function (r) { if (r === "ok") { try { localStorage.removeItem(k); } catch (e) {} } });
        }));
      }).then(function () { return "ok"; }, function () { mode = "ls"; return "ls"; });
    },
    load: function (k) {
      if (mode === "ls") { try { return localStorage.getItem(k); } catch (e) { return null; } }
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
    },
    save: function (k, v) {
      if (mode === "ls") { try { localStorage.setItem(k, v); st.saved = Date.now(); st.err = ""; } catch (e) { st.err = "write"; } return; }
      mem[k] = v; queueWrite(k, v);
    },
    remove: function (k) {
      if (mode === "ls") { try { localStorage.removeItem(k); } catch (e) {} return; }
      delete mem[k]; queueWrite(k, null);
      try { localStorage.removeItem(k); } catch (e) {}
    },
    clear: function () {
      Object.keys(mem).forEach(function (k) { queueWrite(k, null); delete mem[k]; });
      // Bigger things saved on their own (collection, prices, suggestions, the combo list).
      idb().then(function (db) { db.transaction("kv", "readwrite").objectStore("kv").delete(IDBKeyRange.bound("manafold.", "manafold.\uffff")); }).catch(function () {});
      try { var ks = []; for (var i = 0; i < localStorage.length; i++) ks.push(localStorage.key(i)); ks.forEach(function (k) { if (k.indexOf("manafold.") === 0) localStorage.removeItem(k); }); } catch (e) {}
    },
    dump: function () { return JSON.stringify(mem); },
    status: function () { return [st.pending + (timer ? 1 : 0), st.saved, st.err, st.used, st.quota, st.persisted ? 1 : 0, mode].join("|"); }
  };
  window.mfVault = {
    signIn: function () {
      return fb().then(function (f) {
        if (f.auth.currentUser) return f.auth.currentUser.uid;
        return f.au.signInAnonymously(f.auth).then(function (c) { return c.user.uid; });
      });
    },
    read: function (p) { return fb().then(function (f) { return f.d.get(f.d.ref(f.db, p)).then(function (s) { return s.exists() ? JSON.stringify(s.val()) : ""; }); }); },
    // Resolves "ok", or "ERR:<code>" (e.g. ERR:PERMISSION_DENIED) so the app can tell a refused write from no internet.
    update: function (json) { return fb().then(function (f) { return f.d.update(f.d.ref(f.db), JSON.parse(json)).then(function () { return "ok"; }, function (e) { return "ERR:" + String((e && (e.code || e.message)) || e); }); }); },
    listen: function (p, id, since) {
      fb().then(function (f) {
        var r = f.d.ref(f.db, p);
        if (since > 0) r = f.d.query(r, f.d.orderByChild("t"), f.d.startAt(since));
        var cb = function (s) { queue.push([id, s.key, JSON.stringify(s.val())]); };
        var a = f.d.onChildAdded(r, cb), b = f.d.onChildChanged(r, cb);
        listeners[id] = function () { a(); b(); };
      });
    },
    unlisten: function (id) { if (listeners[id]) { listeners[id](); delete listeners[id]; } },
    drain: function () { var q = queue; queue = []; return JSON.stringify(q); },
    email: function () { return fb().then(function (f) { var u = f.auth.currentUser; return u && !u.isAnonymous && u.email ? u.email : ""; }); },
    google: function () {
      return fb().then(function (f) {
        var p = new f.au.GoogleAuthProvider();
        var u = f.auth.currentUser;
        var go = (u && u.isAnonymous) ? f.au.linkWithPopup(u, p) : f.au.signInWithPopup(f.auth, p);
        return go.catch(function (e) {
          if (e && e.code === "auth/credential-already-in-use") {
            var cred = f.au.GoogleAuthProvider.credentialFromError(e);
            return f.au.signInWithCredential(f.auth, cred);
          }
          if (e && (e.code === "auth/popup-closed-by-user" || e.code === "auth/cancelled-popup-request")) return null;
          throw new Error(e && e.code === "auth/operation-not-allowed" ? "Google sign-in isn't switched on yet." :
            e && e.code === "auth/unauthorized-domain" ? "Google sign-in isn't allowed on this site yet." : "Google sign-in didn't work. Try again.");
        }).then(function (r) { return r === null ? "" : (f.auth.currentUser && f.auth.currentUser.email) || ""; });
      });
    }
  };
  // A short note over the app ("Copied").
  var noteTimer = null;
  window.mfNote = function (text) {
    var e = document.getElementById("mfNoteBox");
    if (!e) { e = document.createElement("div"); e.id = "mfNoteBox"; e.style.cssText = "position:fixed;z-index:51;left:50%;transform:translateX(-50%);bottom:96px;max-width:90vw;padding:10px 18px;border-radius:20px;border:1px solid #FF5A00;background:#17171C;color:#F2ECE6;font:600 14px system-ui,sans-serif;pointer-events:none"; document.body.appendChild(e); }
    e.textContent = text;
    clearTimeout(noteTimer); noteTimer = setTimeout(function () { e.remove(); }, 2500);
  };

  // Live Play rooms: the same database, with changes handed straight to the app as they arrive.
  var liveStops = {}, liveN = 0;
  function at(f, p) { return f.d.ref(f.db, p); }
  function lost(e) { console.warn("live room: " + ((e && (e.code || e.message)) || e)); }
  // Guest sign-in happens first; writes after it go out in the order they were made.
  var chain = Promise.resolve();
  function send(work) { var p = chain.then(function () { return fb(); }).then(function (f) { return { w: work(f) }; }); chain = p.catch(function () {}); return p.then(function (x) { return x.w; }); }
  window.mfLive = {
    get: function (p) { return fb().then(function (f) { return f.d.get(at(f, p)); }).then(function (s) { return s.exists() ? JSON.stringify(s.val()) : ""; }); },
    write: function (p, json) { return send(function (f) { return f.d.set(at(f, p), JSON.parse(json)); }).then(function () { return "ok"; }); },
    set: function (p, json) { send(function (f) { f.d.set(at(f, p), JSON.parse(json)).catch(lost); }).catch(lost); },
    update: function (p, json) { send(function (f) { f.d.update(at(f, p), JSON.parse(json)).catch(lost); }).catch(lost); },
    gone: function (p) { send(function (f) { f.d.onDisconnect(at(f, p)).remove().catch(lost); }).catch(lost); },
    listen: function (p, onValue, onLost) {
      var id = "v" + (++liveN), off = false;
      liveStops[id] = function () { off = true; };
      fb().then(function (f) {
        if (off) return;
        liveStops[id] = f.d.onValue(at(f, p), function (s) { onValue(s.exists() ? JSON.stringify(s.val()) : ""); }, function (e) { onLost(String((e && e.message) || e)); });
      }).catch(function (e) { onLost(String((e && e.message) || e)); });
      return id;
    },
    stop: function (id) { if (liveStops[id]) { liveStops[id](); delete liveStops[id]; } },
    // Take a place only if it's free, or whoever held it was last seen before "stale" (-1: only if free).
    claim: function (p, json, stale) {
      return fb().then(function (f) {
        return f.d.runTransaction(at(f, p), function (cur) {
          if (cur !== null && (stale < 0 || (cur.last && cur.last > stale))) return;
          return JSON.parse(json);
        });
      }).then(function (r) { return r.committed ? "yes" : ""; }, function () { return ""; });
    }
  };
})();
