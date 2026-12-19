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
  function idb() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open("manafold", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("kv"); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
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
    put: function (k, v) {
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
})();
