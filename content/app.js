/* Reddit Mail View: a mail-client style skin for old.reddit.com.
   The extension makes no data requests of its own. It only reads the page Reddit
   already sent, and moves between normal Reddit pages. */
var OLV = (function () {
  "use strict";

  // ---------------------------------------------------------------- config
  const APP_TITLE = "Mail";
  const DEFAULT_SUBS = ["technology", "worldnews", "programming", "AskReddit", "pics"];
  const MAX_READ = 6000;
  const MAX_LOCAL = 800;
  const FRAME_TIMEOUT_MS = 15000;
  const SORTS = [
    ["hot", "Hot", "fire"],
    ["new", "New", "sparkle"],
    ["top", "Top", "trophy"],
    ["rising", "Rising", "arrow_trending"],
    ["controversial", "Controversial", "comment"],
  ];
  const TOP_TIMES = [
    ["hour", "Past hour"], ["day", "Today"], ["week", "This week"],
    ["month", "This month"], ["year", "This year"], ["all", "All time"],
  ];
  const BUILTIN = {
    home: { label: "Inbox", icon: "mail_inbox" },
    popular: { label: "Popular", icon: "fire" },
    all: { label: "All", icon: "globe" },
    flagged: { label: "Flagged", icon: "flag", local: true },
    archive: { label: "Archive", icon: "archive", local: true },
    deleted: { label: "Deleted Items", icon: "delete", local: true },
  };
  const AVATAR_COLORS = [
    ["#e9d5f5", "#5c2e91"], ["#d4e7f7", "#0f548c"], ["#dbf0d7", "#2f6a1f"],
    ["#fde7d7", "#a1420a"], ["#f9d9dd", "#a4262c"], ["#d6f1f2", "#00666d"],
    ["#fbf0c8", "#7a5d00"], ["#e3e1f6", "#4b53bc"], ["#f6d9ee", "#9b0f71"],
    ["#e0e8d1", "#4f6a1c"],
  ];

  // Lets the test harness point frames at local files. Unused in Firefox.
  // prepareFrame(allowImages) runs before each reading-pane load (Chrome uses it to
  // switch image blocking for the tab; Firefox decides per request instead).
  const config = { frameUrl: null, navigate: null, prepareFrame: null };
  let frameSeq = 0;
  function prepare(allow) {
    try { return Promise.resolve(config.prepareFrame ? config.prepareFrame(allow) : null).catch(() => {}); }
    catch (e) { return Promise.resolve(); }
  }

  // ----------------------------------------------------------------- state
  const DEFAULTS = {
    subs: DEFAULT_SUBS.slice(),
    favorites: ["home"],
    images: "block",          // "block" | "load"
    imageSubs: {},            // lower-case sub -> true
    sort: "hot",
    topTime: "day",
    readingPane: "bottom",    // "bottom" | "right" | "off"
    folderPane: true,
    ribbonCollapsed: false,
    split: 0.45,
    expanded: { favorites: true, account: true, subs: true },
  };
  let S = clone(DEFAULTS);
  let read = new Set();
  let local = { archive: {}, flagged: {}, deleted: {} };
  let counts = {};
  let store = null;
  let me = "";
  let pageSubs = [];
  let mode = "main";

  const R = {
    folder: "home",
    pageLabel: "",
    search: null,
    sort: "hot",
    topTime: "day",
    tab: "focused",
    posts: [],
    pagePosts: [],
    next: null,
    prev: null,
    selected: null,
    framePost: null,
    frameState: "idle",   // idle | loading | ready | failed
    frameTimer: null,
    unreadOnly: false,
    ribbonTab: "home",
    rowEls: new Map(),
    fullRead: false,
  };
  const E = {};

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  const WEB = /^https?:$/.test(location.protocol);
  function targetOrigin() { return WEB ? location.origin : "*"; }

  // --------------------------------------------------------------- helpers
  const iconCache = new Map();
  function iconTemplate(name) {
    if (!iconCache.has(name)) {
      const src = '<svg xmlns="http://www.w3.org/2000/svg">' + (OLV_ICON_PATHS[name] || "") + "</svg>";
      iconCache.set(name, new DOMParser().parseFromString(src, "image/svg+xml").documentElement);
    }
    return iconCache.get(name);
  }
  function icon(name, size, cls) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 20 20");
    svg.setAttribute("width", size || 20);
    svg.setAttribute("height", size || 20);
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "olv-ic" + (cls ? " " + cls : ""));
    Array.from(iconTemplate(name).childNodes).forEach((n) => svg.appendChild(document.importNode(n, true)));
    return svg;
  }

  const PROPS = ["value", "checked", "disabled", "href", "src", "title", "target", "rel", "placeholder", "type",
    "tabIndex", "controls", "loop", "muted", "autoplay", "poster", "preload", "alt", "loading", "spellcheck"];
  function h(tag, props) {
    const el = document.createElement(tag);
    if (props) {
      for (const k of Object.keys(props)) {
        const v = props[k];
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k === "style") el.setAttribute("style", v);
        else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (PROPS.includes(k)) el[k] = v;
        else el.setAttribute(k, v === true ? "" : v);
      }
    }
    for (let i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function add(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach((k) => add(el, k));
    else if (typeof kid === "string" || typeof kid === "number") el.appendChild(document.createTextNode(String(kid)));
    else el.appendChild(kid);
  }

  function fmtNum(n) {
    n = Number(n) || 0;
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (Math.abs(n) >= 1e4) return Math.round(n / 1e3) + "k";
    if (Math.abs(n) >= 1e3) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    return String(n);
  }
  function hm(d) { return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }); }
  function fmtListTime(sec) {
    if (!sec) return "";
    const d = new Date(sec * 1000), now = new Date();
    if (d.toDateString() === now.toDateString()) return hm(d);
    if (now - d < 6 * 864e5) return d.toLocaleDateString(undefined, { weekday: "short" }) + " " + hm(d);
    return d.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit", year: "numeric" });
  }
  function fmtFull(sec) {
    if (!sec) return "";
    const d = new Date(sec * 1000);
    return d.toLocaleDateString(undefined, { weekday: "short" }) + " " +
      d.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit", year: "numeric" }) + " " + hm(d);
  }
  function ago(sec) {
    if (!sec) return "";
    const s = Math.max(0, Date.now() / 1000 - sec);
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + " min ago";
    if (s < 86400) return Math.floor(s / 3600) + " h ago";
    if (s < 86400 * 30) { const d = Math.floor(s / 86400); return d + (d === 1 ? " day ago" : " days ago"); }
    return fmtListTime(sec);
  }
  function hashStr(str) { let x = 0; for (let i = 0; i < str.length; i++) x = (x * 31 + str.charCodeAt(i)) | 0; return Math.abs(x); }
  function avatar(name, size) {
    const [bg, fg] = AVATAR_COLORS[hashStr(name || "?") % AVATAR_COLORS.length];
    const clean = (name || "?").replace(/^(u\/|r\/)/, "");
    return h("span", { class: "olv-avatar", style: `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.42)}px;background:${bg};color:${fg}` },
      clean.charAt(0).toUpperCase());
  }
  function folderLabel(key) {
    if (BUILTIN[key]) return BUILTIN[key].label;
    if (key && key.startsWith("r:")) return "r/" + key.slice(2);
    if (key === "page") return R.pageLabel || "Reddit";
    return key;
  }
  function isLocal(key) { return !!(BUILTIN[key] && BUILTIN[key].local); }
  function localView() { return isLocal(R.folder) && !R.search; }
  function isMulti() { return R.search ? !R.search.sub : !R.folder.startsWith("r:"); }
  function currentSub() { return R.folder.startsWith("r:") ? R.folder.slice(2) : null; }
  // The normal Reddit page for a post (?olv=0 tells the extension to leave it alone).
  function permalink(p) {
    const u = new URL(p.permalink || "/", location.origin && location.origin !== "null" ? location.origin : "https://old.reddit.com");
    u.searchParams.set("olv", "0");
    return u.href;
  }
  function shareLink(p) { return "https://www.reddit.com" + (p.permalink || "/"); }
  function safeUrl(u) {
    if (!u) return null;
    try {
      const url = new URL(u, location.origin);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch (e) { return null; }
  }
  function isImageUrl(u) {
    try {
      const url = new URL(u);
      if (/^(i|preview)\.redd\.it$/.test(url.hostname) || url.hostname === "i.imgur.com") return /\.(jpe?g|png|gif|webp)$/i.test(url.pathname);
    } catch (e) { /* ignore */ }
    return false;
  }
  function navigate(url) {
    if (config.navigate) config.navigate(url);
    else location.href = url;
  }
  function urlFor(key, sort, t) {
    sort = sort || "hot";
    let base = key === "popular" ? "/r/popular/" : key === "all" ? "/r/all/" : key.startsWith("r:") ? "/r/" + key.slice(2) + "/" : "/";
    if (sort !== "hot") base += sort + "/";
    if (sort === "top" || sort === "controversial") base += "?t=" + (t || "day");
    return base;
  }

  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const arr = Array.from(read);
      store.set({
        olv_settings: S,
        olv_read: arr.slice(Math.max(0, arr.length - MAX_READ)),
        olv_local: local,
        olv_counts: counts,
      }).catch(() => {});
    }, 250);
  }
  function applyStored(got) {
    if (got.olv_settings) S = Object.assign(clone(DEFAULTS), got.olv_settings);
    if (Array.isArray(got.olv_read)) read = new Set(got.olv_read);
    if (got.olv_local) local = Object.assign({ archive: {}, flagged: {}, deleted: {} }, got.olv_local);
    if (got.olv_counts) counts = got.olv_counts;
  }

  function fileName(u) {
    try { const n = new URL(u).pathname.split("/").pop(); return n && n.length < 60 && /\.\w{2,5}$/.test(n) ? n : "image.jpg"; } catch (e) { return "image.jpg"; }
  }
  function externalLink(p) {
    if (!p || p.is_self || !p.url) return null;
    if (/^(i|v|preview)\.redd\.it$/.test(p.domain || "") || p.is_gallery) return null;
    const u = safeUrl(p.url);
    if (!u) return null;
    try {
      const url = new URL(u);
      if (/(^|\.)reddit\.com$/.test(url.hostname) && /\/(comments|gallery)\//.test(url.pathname)) return null;
    } catch (e) { /* ignore */ }
    return u;
  }
  function hasMedia(p) {
    return !!(p && (p.is_gallery || p.is_video || /^(i|v|preview)\.redd\.it$/.test(p.domain || "") || isImageUrl(p.url || "")));
  }
  function imagesAllowed(p, frameFlag) {
    return S.images === "load" || !!S.imageSubs[((p && p.subreddit) || "").toLowerCase()] || !!frameFlag;
  }

  // ------------------------------------------------------------ sanitizer
  const ALLOWED = new Set(["P", "BR", "A", "STRONG", "B", "EM", "I", "DEL", "S", "SUP", "SUB", "CODE", "PRE",
    "BLOCKQUOTE", "UL", "OL", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "TABLE", "THEAD", "TBODY",
    "TR", "TH", "TD", "SPAN", "DIV"]);
  function sanitize(html, imagesOn) {
    const doc = new DOMParser().parseFromString(html || "", "text/html");
    const frag = document.createDocumentFragment();
    Array.from(doc.body.childNodes).forEach((n) => { const c = clean(n); if (c) frag.appendChild(c); });
    return frag;
    function clean(n) {
      if (n.nodeType === 3) return document.createTextNode(n.nodeValue);
      if (n.nodeType !== 1) return null;
      const tag = n.tagName;
      if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "FORM", "INPUT", "SVG", "MATH", "IMG", "VIDEO", "BUTTON"].includes(tag)) return null;
      if (!ALLOWED.has(tag)) {
        const f = document.createDocumentFragment();
        Array.from(n.childNodes).forEach((k) => { const c = clean(k); if (c) f.appendChild(c); });
        return f;
      }
      let el;
      if (tag === "A") {
        const href = safeUrl(n.getAttribute("href"));
        if (imagesOn && href && isImageUrl(href)) {
          return h("a", { href, target: "_blank", rel: "noopener noreferrer", class: "olv-inline-img-link" },
            h("img", { src: href, class: "olv-inline-img", loading: "lazy", alt: n.textContent || "" }));
        }
        el = document.createElement("a");
        if (href) { el.href = href; el.target = "_blank"; el.rel = "noopener noreferrer"; }
      } else {
        el = document.createElement(tag.toLowerCase());
      }
      if (tag === "SPAN" && n.classList.contains("md-spoiler-text")) {
        el.className = "olv-spoiler";
        el.title = "Spoiler: click to reveal";
        el.addEventListener("click", () => el.classList.add("revealed"));
      }
      Array.from(n.childNodes).forEach((k) => { const c = clean(k); if (c) el.appendChild(c); });
      return el;
    }
  }

  // -------------------------------------------------------- menus/dialogs
  function closeMenus() { document.querySelectorAll(".olv-menu").forEach((m) => m.remove()); }
  function showMenu(anchor, items) {
    closeMenus();
    const menu = h("div", { class: "olv-menu", role: "menu" });
    items.forEach((it) => {
      if (!it) return;
      if (it.sep) { menu.appendChild(h("div", { class: "olv-menu-sep" })); return; }
      if (it.header) { menu.appendChild(h("div", { class: "olv-menu-header" }, it.header)); return; }
      menu.appendChild(h("button", {
        class: "olv-menu-item" + (it.checked ? " checked" : "") + (it.danger ? " danger" : ""),
        disabled: !!it.disabled,
        onclick: (e) => { e.stopPropagation(); closeMenus(); it.onClick && it.onClick(); },
      },
      h("span", { class: "olv-menu-check" }, it.checked ? icon("checkmark_circle", 16) : null),
      it.icon ? icon(it.icon, 18) : h("span", { class: "olv-menu-noicon" }),
      h("span", { class: "olv-menu-label" }, it.label)));
    });
    document.body.appendChild(menu);
    let x, y;
    if (anchor && anchor.getBoundingClientRect) {
      const r = anchor.getBoundingClientRect(); x = r.left; y = r.bottom + 2;
    } else { x = anchor.x; y = anchor.y; }
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    if (x + mw > innerWidth - 8) x = innerWidth - mw - 8;
    if (y + mh > innerHeight - 8) y = Math.max(8, y - mh - 4);
    menu.style.left = x + "px"; menu.style.top = y + "px";
    setTimeout(() => {
      const off = (e) => { if (!menu.contains(e.target)) { closeMenus(); document.removeEventListener("mousedown", off, true); } };
      document.addEventListener("mousedown", off, true);
    }, 0);
  }

  function showDialog({ title, body, okLabel, onOk, cancelLabel }) {
    const err = h("div", { class: "olv-dialog-error" });
    const ok = okLabel ? h("button", { class: "olv-btn primary" }, okLabel) : null;
    const close = () => overlay.remove();
    const dlg = h("div", { class: "olv-dialog", role: "dialog" },
      h("div", { class: "olv-dialog-title" }, h("span", null, title),
        h("button", { class: "olv-iconbtn", title: "Close", onclick: close }, icon("dismiss", 20))),
      h("div", { class: "olv-dialog-body" }, body, err),
      h("div", { class: "olv-dialog-actions" }, ok,
        h("button", { class: "olv-btn", onclick: close }, cancelLabel || (okLabel ? "Cancel" : "Close"))));
    const overlay = h("div", { class: "olv-overlay", onmousedown: (e) => { if (e.target === overlay) close(); } }, dlg);
    if (ok) ok.addEventListener("click", async () => {
      ok.disabled = true; err.textContent = "";
      try { const r = await onOk(); if (r !== false) close(); }
      catch (e) { err.textContent = e.message || String(e); }
      finally { ok.disabled = false; }
    });
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
      if (e.key === "Enter" && ok && e.target.tagName === "INPUT") ok.click();
    });
    document.body.appendChild(overlay);
    const first = dlg.querySelector("input");
    if (first) first.focus();
    return { close };
  }

  let toastTimer = null;
  function toast(msg) {
    let t = document.querySelector(".olv-toast");
    if (!t) { t = h("div", { class: "olv-toast" }); document.body.appendChild(t); }
    t.replaceChildren(icon("info", 18), h("span", null, msg));
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
  }

  // --------------------------------------------------------------- actions
  function selectFolder(key) {
    if (isLocal(key)) {
      R.folder = key; R.search = null; R.tab = "focused"; R.selected = null; R.fullRead = false;
      try { history.replaceState(null, "", location.pathname + location.search + "#olv=" + key); } catch (e) { /* ignore */ }
      loadLocal();
      renderAll();
      return;
    }
    const sort = S.sort || "hot";
    navigate(urlFor(key, sort, S.topTime));
  }
  function loadLocal() {
    if (localView()) R.posts = Object.values(local[R.folder]).sort((a, b) => (b._savedAt || 0) - (a._savedAt || 0));
    else R.posts = R.pagePosts;
  }
  function refresh() {
    if (localView()) { loadLocal(); renderAll(); return; }
    location.reload();
  }

  function addSubDialog(prefill) {
    const input = h("input", { class: "olv-input", placeholder: "e.g. raspberry_pi", value: prefill || "", spellcheck: false });
    showDialog({
      title: "Add a subreddit",
      body: h("div", null,
        h("label", { class: "olv-field-label" }, "Subreddit name"),
        h("div", { class: "olv-input-prefix" }, h("span", null, "r/"), input),
        h("p", { class: "olv-hint" }, "It will appear under Subreddits in the folder pane. Right-click it to add it to Favorites.")),
      okLabel: "Add",
      onOk: async () => {
        const name = input.value.trim().replace(/^\/?r\//i, "").replace(/\/.*$/, "");
        if (!/^[A-Za-z0-9_]{2,21}$/.test(name)) throw new Error("That doesn't look like a subreddit name.");
        addSub(name, true);
      },
    });
  }
  function addSub(name, go) {
    if (!S.subs.some((s) => s.toLowerCase() === name.toLowerCase())) S.subs.push(name);
    S.subs.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    S.expanded.subs = true;
    save();
    if (go) { renderFolders(); setTimeout(() => selectFolder("r:" + name), 300); } else renderFolders();
  }
  function removeSub(name) {
    S.subs = S.subs.filter((s) => s.toLowerCase() !== name.toLowerCase());
    S.favorites = S.favorites.filter((f) => f.toLowerCase() !== ("r:" + name).toLowerCase());
    save();
    renderFolders();
  }
  function toggleFavorite(key) {
    const i = S.favorites.indexOf(key);
    if (i >= 0) S.favorites.splice(i, 1); else S.favorites.push(key);
    save(); renderFolders();
  }
  function importSubscriptions() {
    if (!me) { toast("Sign in to Reddit first, then try again."); return; }
    if (!pageSubs.length) { toast("Couldn't find your subscriptions on this page."); return; }
    let n = 0;
    pageSubs.forEach((name) => { if (!S.subs.some((s) => s.toLowerCase() === name.toLowerCase())) { S.subs.push(name); n++; } });
    S.subs.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    S.expanded.subs = true;
    save(); renderFolders();
    toast(n ? `Imported ${n} subreddit${n === 1 ? "" : "s"}.` : "All your subscriptions are already in the list.");
  }

  function setImages(mode) {
    S.images = mode; save();
    renderRibbon();
    reloadFrame();
    toast(mode === "load" ? "Images on: posts will load pictures and video." : "Images off: pictures and video won't be downloaded.");
  }
  function toggleSubImages(sub) {
    const k = sub.toLowerCase();
    if (S.imageSubs[k]) delete S.imageSubs[k]; else S.imageSubs[k] = true;
    save(); renderRibbon(); reloadFrame();
  }
  function setSort(sort, t) {
    S.sort = sort; if (t) S.topTime = t; save();
    if (localView() || R.search) { renderRibbon(); return; }
    navigate(urlFor(R.folder === "page" ? "home" : R.folder, sort, S.topTime));
  }
  function setPane(m) { S.readingPane = m; R.fullRead = false; save(); applyLayout(); renderAll(); }

  function current() {
    return R.posts.find((p) => p.id === R.selected) || (R.framePost && R.framePost.id === R.selected ? R.framePost : null);
  }
  function selectPost(id, opts) {
    R.selected = id;
    const p = current();
    if (p && !read.has(p.id)) { read.add(p.id); updateCount(); save(); renderFolders(); }
    if (S.readingPane === "off" && !(opts && opts.keepList)) R.fullRead = true;
    updateRows();
    applyLayout();
    openInFrame(p, opts && opts.forceImages);
    renderRibbon();
    const el = R.rowEls.get(id);
    if (el) el.scrollIntoView({ block: "nearest" });
  }
  function move(delta) {
    const list = visiblePosts();
    if (!list.length) return;
    let i = list.findIndex((p) => p.id === R.selected);
    i = i < 0 ? 0 : Math.min(list.length - 1, Math.max(0, i + delta));
    selectPost(list[i].id, { keepList: !R.fullRead });
  }
  function stamp(p) { return Object.assign({}, p, { _savedAt: Date.now() }); }
  function capLocal(bucket) {
    const ent = Object.entries(local[bucket]);
    if (ent.length > MAX_LOCAL) {
      ent.sort((a, b) => (a[1]._savedAt || 0) - (b[1]._savedAt || 0));
      ent.slice(0, ent.length - MAX_LOCAL).forEach(([k]) => delete local[bucket][k]);
    }
  }
  function toggleBucket(bucket, p, onMsg, offMsg) {
    if (!p) return;
    if (local[bucket][p.id]) { delete local[bucket][p.id]; toast(offMsg); }
    else { local[bucket][p.id] = stamp(p); capLocal(bucket); toast(onMsg); }
    save();
    if (R.folder === bucket && !R.search) { removeFromView(p.id); loadLocal(); renderList(); }
    renderFolders(); renderRibbon(); updateRows();
  }
  function removeFromView(id) {
    const list = visiblePosts();
    const i = list.findIndex((p) => p.id === id);
    const next = list[i + 1] || list[i - 1];
    R.selected = next ? next.id : null;
  }
  function deletePost(p) {
    if (!p) return;
    if (R.folder === "deleted" && !R.search) {
      delete local.deleted[p.id]; save();
      removeFromView(p.id); loadLocal();
      toast("Restored. It will show up in its subreddit again.");
      renderList(); renderFolders(); openInFrame(current()); renderRibbon();
      return;
    }
    removeFromView(p.id);
    local.deleted[p.id] = stamp(p); capLocal("deleted");
    if (localView()) { delete local[R.folder][p.id]; loadLocal(); }
    save();
    updateCount(); renderList(); renderFolders(); openInFrame(current()); renderRibbon();
    toast("Moved to Deleted Items.");
  }
  function markUnread(p) {
    if (!p) return;
    read.delete(p.id); updateCount(); save(); updateRows(); renderFolders();
  }
  function markAllRead() {
    visiblePosts().forEach((p) => read.add(p.id));
    updateCount(); save(); updateRows(); renderFolders();
  }
  function openOnReddit(p) { if (p) window.open(permalink(p), "_blank", "noopener"); }
  async function copyLink(p) {
    if (!p) return;
    try { await navigator.clipboard.writeText(shareLink(p)); toast("Link copied to clipboard."); }
    catch (e) { toast(shareLink(p)); }
  }
  function doSearch(q) {
    q = q.trim();
    if (!q) return;
    const m = q.match(/^\/?r\/([A-Za-z0-9_]{2,21})\/?$/i);
    if (m) {
      const existing = S.subs.find((s) => s.toLowerCase() === m[1].toLowerCase());
      if (existing) selectFolder("r:" + existing); else addSubDialog(m[1]);
      return;
    }
    const sub = currentSub();
    navigate((sub ? `/r/${sub}/search?restrict_sr=on&` : "/search?") + "q=" + encodeURIComponent(q) + "&sort=relevance&t=all");
  }
  function updateCount() {
    if (R.search || localView() || R.folder === "page") return;
    counts[R.folder] = R.pagePosts.filter((p) => !read.has(p.id) && !local.deleted[p.id]).length;
  }
  function visiblePosts() {
    let ps = R.posts;
    if (!localView()) {
      ps = ps.filter((p) => !local.deleted[p.id]);
      ps = ps.filter((p) => (R.tab === "other" ? !!p.stickied : !p.stickied));
    }
    if (R.unreadOnly) ps = ps.filter((p) => !read.has(p.id) || p.id === R.selected);
    return ps;
  }

  // ----------------------------------------------------------------- shell
  function buildShell(root) {
    E.titlebar = h("header", { class: "olv-titlebar" });
    E.rail = h("nav", { class: "olv-rail" });
    E.menubar = h("div", { class: "olv-menubar" });
    E.ribbon = h("div", { class: "olv-ribbon" });
    E.folders = h("aside", { class: "olv-folders" });
    E.listTabs = h("div", { class: "olv-list-tabs" });
    E.listHead = h("div", { class: "olv-list-head" });
    E.listBody = h("div", { class: "olv-list-body", tabIndex: 0 });
    E.list = h("div", { class: "olv-list" }, E.listTabs, E.listHead, E.listBody);
    E.splitter = h("div", { class: "olv-splitter" });
    E.reading = h("div", { class: "olv-reading" });
    E.content = h("section", { class: "olv-content" }, E.list, E.splitter, E.reading);
    E.workspace = h("div", { class: "olv-workspace" }, E.folders, E.content);
    E.main = h("div", { class: "olv-main" }, E.menubar, E.ribbon, E.workspace);
    E.app = h("div", { id: "olv-app" }, E.titlebar, h("div", { class: "olv-body" }, E.rail, E.main));
    root.appendChild(E.app);
    buildReadingPane();
    initSplitter();
    buildTitlebar();
    buildRail();
  }

  function buildTitlebar() {
    E.searchInput = h("input", { class: "olv-search-input", type: "search", placeholder: "Search", spellcheck: false });
    if (R.search) E.searchInput.value = R.search.q;
    E.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") doSearch(E.searchInput.value);
      if (e.key === "Escape") { E.searchInput.value = ""; E.searchInput.blur(); }
    });
    E.avatarSlot = h("button", { class: "olv-tb-avatar", title: "Account", onclick: (e) => accountMenu(e.currentTarget) });
    E.titlebar.append(
      h("div", { class: "olv-tb-left" }, h("span", { class: "olv-tb-logo" }, icon("mail_filled", 22)), h("span", { class: "olv-tb-title" }, APP_TITLE)),
      h("div", { class: "olv-tb-search" }, icon("search", 18), E.searchInput),
      h("div", { class: "olv-tb-right" },
        h("button", { class: "olv-tb-btn", title: "Notifications", onclick: () => toast("No new notifications.") }, icon("alert", 20)),
        h("button", { class: "olv-tb-btn", title: "Settings and more", onclick: (e) => moreMenu(e.currentTarget) }, icon("more_horizontal", 20)),
        E.avatarSlot));
  }
  function renderTitlebar() {
    E.avatarSlot.replaceChildren(me ? avatar(me, 32) : h("span", { class: "olv-avatar anon" }, icon("person", 18)));
    E.searchInput.placeholder = currentSub() ? `Search r/${currentSub()}` : "Search Reddit  (type r/name to jump)";
  }
  function accountMenu(anchor) {
    showMenu(anchor, [
      { header: me ? "Signed in as u/" + me : "Not signed in to Reddit" },
      me ? { label: "Open my Reddit profile", icon: "person", onClick: () => window.open(location.origin + "/user/" + me, "_blank") }
        : { label: "Sign in to Reddit", icon: "person_add", onClick: () => window.open(location.origin + "/login", "_blank") },
      { label: "Import my subscriptions", icon: "folder_add", disabled: !me, onClick: importSubscriptions },
    ]);
  }
  function moreMenu(anchor) {
    showMenu(anchor, [
      { label: "Keyboard shortcuts", icon: "keyboard", onClick: shortcutsDialog },
      { label: "About this viewer", icon: "info", onClick: aboutDialog },
      { label: "Show the normal Reddit page", icon: "open", onClick: classicView },
      { sep: true },
      { label: "Reset settings…", icon: "arrow_counterclockwise", danger: true, onClick: resetDialog },
    ]);
  }
  function classicView() {
    store.set({ olv_enabled: false }).then(() => location.reload());
  }

  function buildRail() {
    const items = [["mail", "Mail", true], ["calendar_ltr", "Calendar"], ["people", "People"], ["attach", "Files"],
      ["checkmark_circle", "To Do"], ["note", "Notes"], ["people_team", "Groups"], ["cloud", "Cloud"], ["apps", "More apps"]];
    items.forEach(([ic, label, active]) => {
      E.rail.appendChild(h("button", {
        class: "olv-rail-btn" + (active ? " active" : ""), title: label,
        onclick: () => { if (!active) toast(label + " isn't part of this viewer."); },
      }, icon(active ? "mail_filled" : ic, 22)));
    });
  }

  // --------------------------------------------------------------- menubar
  function renderMenubar() {
    const tabs = [["home", "Home"], ["view", "View"], ["help", "Help"]];
    E.status = h("div", { class: "olv-menubar-status" });
    E.menubar.replaceChildren(
      h("button", { class: "olv-iconbtn olv-hamburger", title: "Show/hide folder pane", onclick: () => { S.folderPane = !S.folderPane; save(); applyLayout(); } }, icon("navigation", 20)),
      h("div", { class: "olv-menubar-tabs", role: "tablist" },
        tabs.map(([k, label]) => h("button", {
          class: "olv-menubar-tab" + (R.ribbonTab === k ? " active" : ""), role: "tab",
          onclick: () => { R.ribbonTab = k; S.ribbonCollapsed = false; save(); renderMenubar(); applyLayout(); },
        }, label))),
      E.status);
    renderStatus();
  }
  function renderStatus() {
    if (!E.status) return;
    const where = R.search ? `Search: "${R.search.q}"` : folderLabel(R.folder);
    const sub = localView() ? `${R.posts.length} items` : `Updated ${hm(new Date())} · ${R.posts.length} items`;
    E.status.replaceChildren(icon("arrow_sync", 16),
      h("div", null, h("div", { class: "olv-status-1" }, where), h("div", { class: "olv-status-2" }, sub)));
  }

  // ---------------------------------------------------------------- ribbon
  function bigBtn(o) {
    return h("button", {
      class: "olv-rb-big" + (o.pressed ? " pressed" : ""), title: o.title || o.label, disabled: !!o.disabled,
      onclick: (e) => o.onClick && o.onClick(e.currentTarget),
    }, h("span", { class: "olv-rb-icon", style: o.color ? "color:" + o.color : null }, icon(o.icon, 28)),
    h("span", { class: "olv-rb-label" }, o.label, o.dropdown ? icon("chevron_down", 12, "olv-dd") : null));
  }
  function smallBtn(o) {
    return h("button", {
      class: "olv-rb-small" + (o.pressed ? " pressed" : ""), title: o.title || o.label, disabled: !!o.disabled,
      onclick: (e) => o.onClick && o.onClick(e.currentTarget),
    }, h("span", { class: "olv-rb-icon", style: o.color ? "color:" + o.color : null }, icon(o.icon, 18)),
    h("span", null, o.label), o.dropdown ? icon("chevron_down", 12, "olv-dd") : null);
  }
  function stack() { return h("div", { class: "olv-rb-stack" }, Array.from(arguments)); }
  function group(label) {
    return h("div", { class: "olv-rb-group" },
      h("div", { class: "olv-rb-items" }, Array.prototype.slice.call(arguments, 1)),
      h("div", { class: "olv-rb-glabel" }, label));
  }
  function sortMenuItems() {
    const items = SORTS.map(([k, label, ic]) => ({ label, icon: ic, checked: R.sort === k, onClick: () => setSort(k) }));
    items.push({ sep: true }, { header: "Time range (Top, Controversial)" });
    TOP_TIMES.forEach(([k, label]) => items.push({
      label, checked: R.topTime === k && (R.sort === "top" || R.sort === "controversial"),
      onClick: () => setSort(R.sort === "controversial" ? "controversial" : "top", k),
    }));
    return items;
  }
  function sortLabel() {
    if (R.search) return "Relevance";
    const s = SORTS.find((x) => x[0] === R.sort);
    let l = s ? s[1] : "Hot";
    if (R.sort === "top" || R.sort === "controversial") l += " · " + (TOP_TIMES.find((t) => t[0] === R.topTime) || ["", ""])[1];
    return l;
  }

  function renderRibbon() {
    if (!E.ribbon) return;
    const p = current();
    const inDeleted = R.folder === "deleted" && !R.search;
    const sub = p ? p.subreddit : currentSub();
    const subAlways = sub && S.imageSubs[sub.toLowerCase()];
    const sortDisabled = !!R.search || localView();
    let groups;
    if (R.ribbonTab === "view") {
      groups = [
        group("Layout",
          bigBtn({ icon: S.readingPane === "right" ? "panel_right" : "panel_bottom", label: "Reading pane", color: "#0f6cbd", dropdown: true,
            onClick: (a) => showMenu(a, [
              { label: "Show on the bottom", icon: "panel_bottom", checked: S.readingPane === "bottom", onClick: () => setPane("bottom") },
              { label: "Show on the right", icon: "panel_right", checked: S.readingPane === "right", onClick: () => setPane("right") },
              { label: "Hide", icon: "eye_off", checked: S.readingPane === "off", onClick: () => setPane("off") },
            ]) }),
          bigBtn({ icon: "panel_left", label: "Folder pane", color: "#0f6cbd", pressed: S.folderPane, onClick: () => { S.folderPane = !S.folderPane; save(); applyLayout(); } })),
        group("Images",
          bigBtn({ icon: S.images === "load" ? "image" : "image_off", label: S.images === "load" ? "Images on" : "Images off", color: "#0f6cbd", pressed: S.images === "load",
            onClick: () => setImages(S.images === "load" ? "block" : "load") })),
        group("Messages",
          stack(
            smallBtn({ icon: "mail_unread", label: R.unreadOnly ? "Show all" : "Unread only", color: "#0f6cbd", pressed: R.unreadOnly, onClick: () => { R.unreadOnly = !R.unreadOnly; renderList(); renderRibbon(); } }),
            smallBtn({ icon: "mail_read", label: "Mark all as read", color: "#0f6cbd", onClick: markAllRead }))),
        group("Reddit",
          bigBtn({ icon: "open", label: "Normal view", color: "#616161", title: "Show the normal Reddit page", onClick: classicView })),
      ];
    } else if (R.ribbonTab === "help") {
      groups = [
        group("Help",
          bigBtn({ icon: "keyboard", label: "Shortcuts", color: "#0f6cbd", onClick: shortcutsDialog }),
          bigBtn({ icon: "question_circle", label: "About", color: "#0f6cbd", onClick: aboutDialog })),
        group("Account",
          bigBtn({ icon: me ? "person" : "person_add", label: me ? "u/" + me : "Sign in", color: "#0f6cbd",
            onClick: () => window.open(location.origin + (me ? "/user/" + me : "/login"), "_blank") }),
          bigBtn({ icon: "folder_add", label: "Import subs", color: "#498205", disabled: !me, onClick: importSubscriptions })),
      ];
    } else {
      groups = [
        group("New",
          bigBtn({ icon: "add", label: "New", color: "#0f6cbd", dropdown: true, onClick: (a) => showMenu(a, [
            { label: "Subreddit…", icon: "folder_add", onClick: () => addSubDialog() },
            { label: "Import my subscriptions", icon: "arrow_sync", disabled: !me, onClick: importSubscriptions },
          ]) })),
        group("Delete",
          stack(
            smallBtn({ icon: "mail_unread", label: "Mark unread", color: "#0f6cbd", disabled: !p, onClick: () => markUnread(p) }),
            smallBtn({ icon: "copy", label: "Copy link", color: "#616161", disabled: !p, onClick: () => copyLink(p) })),
          bigBtn({ icon: inDeleted ? "arrow_counterclockwise" : "delete", label: inDeleted ? "Restore" : "Delete", color: "#616161", disabled: !p, onClick: () => deletePost(p) }),
          bigBtn({ icon: "archive", label: p && local.archive[p.id] ? "Unarchive" : "Archive", color: "#498205", disabled: !p,
            onClick: () => toggleBucket("archive", p, "Saved to Archive.", "Removed from Archive.") })),
        group("Respond",
          stack(
            smallBtn({ icon: "arrow_reply", label: "Reply", color: "#7a3fbf", disabled: !p, title: "Reply on Reddit", onClick: () => openOnReddit(p) }),
            smallBtn({ icon: "arrow_reply_all", label: "Reply all", color: "#7a3fbf", disabled: !p, title: "Open the thread on Reddit", onClick: () => openOnReddit(p) }),
            smallBtn({ icon: "arrow_forward", label: "Forward", color: "#0f6cbd", disabled: !p, title: "Copy link to share", onClick: () => copyLink(p) })),
          bigBtn({ icon: "open", label: "Open", color: "#0f6cbd", disabled: !p, title: "Open on Reddit", onClick: () => openOnReddit(p) })),
        group("Images",
          bigBtn({ icon: S.images === "load" ? "image" : "image_off", label: S.images === "load" ? "Images on" : "Images off",
            color: S.images === "load" ? "#0f6cbd" : "#616161", pressed: S.images === "load",
            title: "Load pictures and video everywhere (on) or never download them (off)",
            onClick: () => setImages(S.images === "load" ? "block" : "load") }),
          stack(
            smallBtn({ icon: "eye", label: "Show for this post", color: "#0f6cbd", disabled: !p || imagesAllowed(p) || !hasMedia(p),
              onClick: () => openInFrame(p, true) }),
            smallBtn({ icon: "star", label: sub ? (subAlways ? "Stop always: r/" + sub : "Always: r/" + sub) : "Always for subreddit",
              color: "#c19c00", disabled: !sub, onClick: () => toggleSubImages(sub) }))),
        group("Sort",
          bigBtn({ icon: "arrow_sort", label: sortLabel(), color: "#0f6cbd", dropdown: true, disabled: sortDisabled,
            onClick: (a) => showMenu(a, sortMenuItems()) })),
        group("Tags",
          stack(
            smallBtn({ icon: "flag", label: p && local.flagged[p.id] ? "Clear flag" : "Flag", color: "#c50f1f", disabled: !p,
              onClick: () => toggleBucket("flagged", p, "Flagged.", "Flag cleared.") }),
            smallBtn({ icon: "mail_read", label: "Mark all as read", color: "#0f6cbd", onClick: markAllRead }),
            smallBtn({ icon: "filter", label: R.unreadOnly ? "Show all" : "Unread only", color: "#0f6cbd", pressed: R.unreadOnly,
              onClick: () => { R.unreadOnly = !R.unreadOnly; renderList(); renderRibbon(); } }))),
        group("Send / Receive",
          bigBtn({ icon: "arrow_sync", label: "Refresh", color: "#0f6cbd", onClick: refresh })),
      ];
    }
    if (S.ribbonCollapsed) {
      E.ribbon.replaceChildren(h("div", { class: "olv-rb-mini" },
        h("button", { class: "olv-rb-small", onclick: refresh }, icon("arrow_sync", 18), "Refresh"),
        h("button", { class: "olv-rb-small", onclick: () => setImages(S.images === "load" ? "block" : "load") }, icon(S.images === "load" ? "image" : "image_off", 18), S.images === "load" ? "Images on" : "Images off"),
        h("button", { class: "olv-rb-small", disabled: sortDisabled, onclick: (e) => showMenu(e.currentTarget, sortMenuItems()) }, icon("arrow_sort", 18), sortLabel()),
        h("span", { class: "olv-flex" }),
        h("button", { class: "olv-rb-collapse static", title: "Expand the ribbon", onclick: () => { S.ribbonCollapsed = false; save(); applyLayout(); } }, icon("chevron_down", 16))));
    } else {
      E.ribbon.replaceChildren(
        h("div", { class: "olv-rb-groups" }, groups),
        h("button", { class: "olv-rb-collapse", title: "Collapse the ribbon", onclick: () => { S.ribbonCollapsed = true; save(); applyLayout(); } }, icon("chevron_up", 16)));
    }
    E.ribbon.classList.toggle("collapsed", !!S.ribbonCollapsed);
  }

  // --------------------------------------------------------------- folders
  function folderItem(key, opts) {
    opts = opts || {};
    const b = BUILTIN[key];
    const name = opts.label || folderLabel(key);
    const ic = opts.icon || (b ? b.icon : "folder");
    const active = !R.search && R.folder.toLowerCase() === key.toLowerCase();
    let count = null;
    if (isLocal(key)) { const n = Object.keys(local[key]).length; if (n) count = h("span", { class: "olv-count muted" }, "[" + n + "]"); }
    else if (counts[key]) count = h("span", { class: "olv-count" }, String(counts[key]));
    return h("button", {
      class: "olv-folder" + (active ? " active" : "") + (opts.indent ? " indent" : ""),
      title: name,
      onclick: () => selectFolder(key),
      oncontextmenu: (e) => { e.preventDefault(); folderMenu(key, { x: e.clientX, y: e.clientY }); },
    }, icon(ic, 20), h("span", { class: "olv-folder-name" }, name), count);
  }
  function folderMenu(key, at) {
    const fav = S.favorites.includes(key);
    const sub = key.startsWith("r:") ? key.slice(2) : null;
    const hasItems = isLocal(key) && Object.keys(local[key]).length;
    showMenu(at, [
      { label: "Open", icon: "folder", onClick: () => selectFolder(key) },
      { label: fav ? "Remove from Favorites" : "Add to Favorites", icon: fav ? "star_filled" : "star", onClick: () => toggleFavorite(key) },
      sub ? { label: S.imageSubs[sub.toLowerCase()] ? "Stop always loading images here" : "Always load images here", icon: "image", onClick: () => toggleSubImages(sub) } : null,
      sub ? { label: "Open on Reddit", icon: "open", onClick: () => window.open(location.origin + "/r/" + sub, "_blank") } : null,
      sub ? { sep: true } : null,
      sub ? { label: "Remove subreddit", icon: "delete", danger: true, onClick: () => removeSub(sub) } : null,
      hasItems ? { sep: true } : null,
      hasItems ? { label: "Empty folder", icon: "delete", danger: true,
        onClick: () => { local[key] = {}; save(); if (R.folder === key) { loadLocal(); renderAll(); } else renderFolders(); } } : null,
    ]);
  }
  function section(id, label, kids, extra) {
    const open = S.expanded[id] !== false;
    return h("div", { class: "olv-fsection" },
      h("div", { class: "olv-fsection-head" },
        h("button", { class: "olv-fsection-toggle", onclick: () => { S.expanded[id] = !open; save(); renderFolders(); } },
          icon(open ? "chevron_down" : "chevron_right", 14), h("span", null, label)),
        extra || null),
      open ? h("div", { class: "olv-fsection-body" }, kids) : null);
  }
  function renderFolders() {
    if (!E.folders) return;
    const subsOpen = S.expanded.subs !== false;
    const favs = S.favorites.map((k) => folderItem(k, { icon: k === "home" ? "mail_inbox" : k.startsWith("r:") ? "star" : null }));
    const pageFolder = R.folder.startsWith("r:") && !S.subs.some((s) => ("r:" + s).toLowerCase() === R.folder.toLowerCase()) ? folderItem(R.folder, { indent: true, icon: "folder_add" }) : null;
    const account = [
      folderItem("home"),
      folderItem("popular"),
      folderItem("all"),
      h("button", { class: "olv-folder", onclick: () => { S.expanded.subs = !subsOpen; save(); renderFolders(); } },
        icon(subsOpen ? "chevron_down" : "chevron_right", 14, "olv-chev"), icon("folder", 20), h("span", { class: "olv-folder-name" }, "Subreddits"),
        h("span", { class: "olv-count muted" }, S.subs.length ? "" + S.subs.length : "")),
      subsOpen ? S.subs.map((s) => folderItem("r:" + s, { indent: true })) : null,
      subsOpen ? pageFolder : null,
      folderItem("flagged"),
      folderItem("archive"),
      folderItem("deleted"),
    ];
    E.folders.replaceChildren(
      section("favorites", "Favorites", favs.length ? favs : h("div", { class: "olv-fempty" }, "Right-click a folder to add it here")),
      section("account", me ? "u/" + me : "Reddit", account,
        h("button", { class: "olv-iconbtn small", title: "Add subreddit", onclick: () => addSubDialog() }, icon("add", 16))),
      h("button", { class: "olv-add-account", onclick: () => addSubDialog() }, icon("folder_add", 20), h("span", null, "Add subreddit")),
      me && pageSubs.length ? h("button", { class: "olv-add-account", onclick: importSubscriptions }, icon("arrow_sync", 20), h("span", null, "Import my subscriptions")) : null);
  }

  // ------------------------------------------------------------------ list
  function renderListHeader() {
    const otherCount = R.posts.filter((p) => p.stickied && !local.deleted[p.id]).length;
    E.listTabs.replaceChildren(
      h("div", { class: "olv-tabs" },
        !localView() ? [
          h("button", { class: "olv-tab" + (R.tab === "focused" ? " active" : ""), onclick: () => { R.tab = "focused"; renderList(); } }, "Focused"),
          h("button", { class: "olv-tab" + (R.tab === "other" ? " active" : ""), title: "Pinned and announcement posts", onclick: () => { R.tab = "other"; renderList(); } },
            "Other", otherCount ? h("span", { class: "olv-tab-count" }, String(otherCount)) : null),
        ] : h("div", { class: "olv-list-title" }, folderLabel(R.folder))),
      h("div", { class: "olv-list-actions" },
        h("button", { class: "olv-la-btn" + (R.unreadOnly ? " pressed" : ""), onclick: () => { R.unreadOnly = !R.unreadOnly; renderList(); renderRibbon(); } },
          icon(R.unreadOnly ? "mail_unread" : "mail_read", 18), R.unreadOnly ? "Unread" : "All"),
        h("button", { class: "olv-la-btn", onclick: refresh, title: "Refresh" }, icon("arrow_sync", 18), "Refresh"),
        h("button", { class: "olv-la-btn", disabled: !!R.search || localView(), onclick: (e) => showMenu(e.currentTarget, sortMenuItems()) },
          icon("arrow_sort", 18), "By " + sortLabel())));
    E.listHead.style.display = S.readingPane === "right" ? "none" : "";
    E.listHead.replaceChildren(
      h("div", null), h("div", { class: "olv-col" }, isMulti() ? "Subreddit" : "From"),
      h("div", null), h("div", { class: "olv-col" }, "Subject"),
      h("div", { class: "olv-col sorted" }, "Received", icon("chevron_down", 12)));
  }

  function rowIcons(p) {
    return h("span", { class: "olv-row-icons" },
      p.over_18 ? h("span", { class: "olv-imp", title: "NSFW" }, icon("important", 16)) : null,
      p.spoiler ? h("span", { class: "olv-imp", title: "Spoiler" }, icon("eye_off", 16)) : null,
      hasMedia(p) ? h("span", { title: p.is_video ? "Video" : p.is_gallery ? "Gallery" : "Image" }, icon(p.is_video ? "video" : "attach", 16)) : null,
      !hasMedia(p) && externalLink(p) ? h("span", { title: p.domain }, icon("link", 16)) : null,
      local.archive[p.id] ? h("span", { title: "In Archive" }, icon("archive", 16)) : null,
      local.flagged[p.id] ? h("span", { class: "olv-flag-ic", title: "Flagged" }, icon("flag", 16)) : null);
  }
  function rowFrom(p) { return isMulti() ? "r/" + p.subreddit : "u/" + p.author; }
  function rowSubject(p, withMeta) {
    return [
      p.link_flair_text ? h("span", { class: "olv-flair" }, p.link_flair_text) : null,
      h("span", { class: "olv-subj-text" }, p.title),
      withMeta ? h("span", { class: "olv-subj-meta" }, `  ${fmtNum(p.score)} pts · ${fmtNum(p.num_comments)} comments`) : null,
    ];
  }
  function buildRow(p) {
    const cards = S.readingPane === "right";
    const handlers = {
      onclick: () => selectPost(p.id),
      ondblclick: () => openOnReddit(p),
      oncontextmenu: (e) => { e.preventDefault(); selectPost(p.id, { keepList: true }); rowMenu(p, { x: e.clientX, y: e.clientY }); },
    };
    let el;
    if (cards) {
      el = h("div", Object.assign({ class: "olv-card" }, handlers),
        h("div", { class: "olv-card-top" }, avatar(rowFrom(p), 32),
          h("div", { class: "olv-card-main" },
            h("div", { class: "olv-card-l1" }, h("span", { class: "olv-from" }, rowFrom(p)), rowIcons(p)),
            h("div", { class: "olv-card-l2" }, h("span", { class: "olv-subj" }, rowSubject(p)), h("span", { class: "olv-time" }, fmtListTime(p.created_utc))),
            h("div", { class: "olv-card-l3" }, p.snippet || (externalLink(p) ? p.domain : `${fmtNum(p.score)} points · ${fmtNum(p.num_comments)} comments`)))));
    } else {
      el = h("div", Object.assign({ class: "olv-row" }, handlers),
        h("span", { class: "olv-row-chev", title: p.num_comments + " comments" }, p.num_comments ? icon("chevron_right", 14) : null),
        h("div", { class: "olv-from", title: "u/" + p.author + " in r/" + p.subreddit }, rowFrom(p)),
        rowIcons(p),
        h("div", { class: "olv-subj", title: p.title }, rowSubject(p, true)),
        h("div", { class: "olv-time" }, fmtListTime(p.created_utc)));
    }
    el.classList.toggle("unread", !read.has(p.id));
    el.classList.toggle("selected", p.id === R.selected);
    return el;
  }
  function rowMenu(p, at) {
    showMenu(at, [
      { label: "Open on Reddit", icon: "open", onClick: () => openOnReddit(p) },
      { label: "Copy link", icon: "copy", onClick: () => copyLink(p) },
      { sep: true },
      { label: read.has(p.id) ? "Mark as unread" : "Mark as read", icon: read.has(p.id) ? "mail_unread" : "mail_read",
        onClick: () => { if (read.has(p.id)) markUnread(p); else { read.add(p.id); updateCount(); save(); updateRows(); renderFolders(); } } },
      { label: local.flagged[p.id] ? "Clear flag" : "Flag", icon: "flag", onClick: () => toggleBucket("flagged", p, "Flagged.", "Flag cleared.") },
      { label: local.archive[p.id] ? "Remove from Archive" : "Archive", icon: "archive", onClick: () => toggleBucket("archive", p, "Saved to Archive.", "Removed from Archive.") },
      { label: "Show images for this post", icon: "image", disabled: imagesAllowed(p) || !hasMedia(p), onClick: () => selectPost(p.id, { keepList: true, forceImages: true }) },
      { sep: true },
      { label: "Go to r/" + p.subreddit, icon: "folder", onClick: () => navigate(urlFor("r:" + p.subreddit, S.sort, S.topTime)) },
      { label: R.folder === "deleted" ? "Restore" : "Delete", icon: R.folder === "deleted" ? "arrow_counterclockwise" : "delete", danger: R.folder !== "deleted", onClick: () => deletePost(p) },
    ]);
  }
  function messageBar(kind, text, actions) {
    return h("div", { class: "olv-msgbar " + kind },
      icon(kind === "error" ? "dismiss" : kind === "warning" ? "important" : "info", 18),
      h("span", { class: "olv-msgbar-text" }, text),
      actions || null);
  }
  function renderList() {
    renderListHeader();
    R.rowEls.clear();
    const body = E.listBody;
    const kids = [];
    if (!me && !localView()) {
      kids.push(messageBar("warning", "You're not signed in to Reddit in this browser, so Reddit may show fewer posts or block pages.",
        h("button", { class: "olv-btn small", onclick: () => window.open(location.origin + "/login", "_blank") }, "Sign in")));
    }
    const list = visiblePosts();
    list.forEach((p) => { const el = buildRow(p); R.rowEls.set(p.id, el); kids.push(el); });
    if (!list.length) kids.push(emptyList());
    if (!localView() && (R.next || R.prev)) {
      kids.push(h("div", { class: "olv-pager" },
        R.prev ? h("button", { class: "olv-btn small", onclick: () => navigate(R.prev) }, icon("chevron_left", 14), "Newer") : null,
        R.next ? h("button", { class: "olv-btn small", onclick: () => navigate(R.next) }, "Older", icon("chevron_right", 14)) : null));
    }
    body.replaceChildren.apply(body, kids);
    body.classList.toggle("cards", S.readingPane === "right");
    renderStatus();
    document.title = (R.search ? `Search: ${R.search.q}` : folderLabel(R.folder)) + (me ? " - u/" + me : "") + " - " + APP_TITLE;
  }
  function emptyList() {
    let title = "All caught up", sub = "Nothing to show on this page.";
    if (R.unreadOnly) { title = "You're all caught up"; sub = "No unread posts in this view."; }
    else if (R.tab === "other") { title = "Nothing in Other"; sub = "Pinned and announcement posts show up here."; }
    else if (R.folder === "archive") { title = "Archive is empty"; sub = "Archive a post to keep it here."; }
    else if (R.folder === "flagged") { title = "No flagged posts"; sub = "Flag a post to find it again later."; }
    else if (R.folder === "deleted") { title = "Deleted Items is empty"; sub = "Posts you delete are hidden from your feeds and kept here."; }
    else if (R.search) { title = "No results"; sub = "Try different words."; }
    return h("div", { class: "olv-empty" }, h("div", { class: "olv-empty-art" }, icon(R.folder === "archive" ? "archive" : "mail_inbox", 64)),
      h("div", { class: "olv-empty-title" }, title), h("div", { class: "olv-empty-sub" }, sub));
  }
  function updateRows() {
    R.rowEls.forEach((el, id) => {
      el.classList.toggle("unread", !read.has(id));
      el.classList.toggle("selected", id === R.selected);
    });
  }

  // ------------------------------------------------- reading pane (main)
  function buildReadingPane() {
    E.frame = h("iframe", { class: "olv-frame", title: "Reading pane" });
    E.frame.setAttribute("referrerpolicy", "same-origin");
    E.readEmpty = h("div", { class: "olv-reading-empty" },
      h("div", { class: "olv-empty-art big" }, icon("mail", 96)),
      h("div", { class: "olv-empty-title" }, "Select an item to read"),
      h("div", { class: "olv-empty-sub" }, "Nothing is selected"));
    E.readLoading = h("div", { class: "olv-reading-loading" }, h("span", { class: "olv-spinner" }), "Loading…");
    E.readFail = h("div", { class: "olv-reading-empty" });
    E.readBack = h("div", { class: "olv-reading-back" },
      h("button", { class: "olv-btn subtle", onclick: () => { R.fullRead = false; applyLayout(); } }, icon("chevron_left", 16), "Back to list"));
    E.reading.append(E.readBack, E.frame, E.readEmpty, E.readLoading, E.readFail);
    window.addEventListener("message", onFrameMessage);
    setFrameState("idle");
  }
  function setFrameState(state) {
    R.frameState = state;
    E.readEmpty.style.display = state === "idle" ? "" : "none";
    E.readLoading.style.display = state === "loading" ? "" : "none";
    E.readFail.style.display = state === "failed" ? "" : "none";
    E.frame.style.visibility = state === "ready" ? "visible" : "hidden";
  }
  function frameSrc(p, forceImages) {
    if (config.frameUrl) return config.frameUrl(p, forceImages);
    const u = new URL(permalink(p));
    u.searchParams.delete("olv");
    u.searchParams.set("olv_frame", "1");
    if (forceImages) u.searchParams.set("olv_img", "1");
    return u.href;
  }
  function openInFrame(p, forceImages) {
    clearTimeout(R.frameTimer);
    if (!p) { E.frame.removeAttribute("src"); setFrameState("idle"); return; }
    setFrameState("loading");
    E.frame.dataset.post = p.id;
    E.frame.dataset.images = forceImages ? "1" : "";
    const seq = ++frameSeq;
    prepare(imagesAllowed(p, forceImages)).then(() => { if (seq === frameSeq) E.frame.src = frameSrc(p, forceImages); });
    R.frameTimer = setTimeout(() => {
      if (R.frameState !== "loading") return;
      E.readFail.replaceChildren(
        h("div", { class: "olv-empty-art" }, icon("mail", 64)),
        h("div", { class: "olv-empty-title" }, "This post didn't load here"),
        h("div", { class: "olv-empty-sub" }, "Reddit may have refused the page. You can still open it on Reddit."),
        h("div", { class: "olv-gap" }),
        h("button", { class: "olv-btn primary", onclick: () => openOnReddit(p) }, icon("open", 16), "Open on Reddit"));
      setFrameState("failed");
    }, FRAME_TIMEOUT_MS);
  }
  function reloadFrame() {
    const p = current();
    if (p && R.frameState !== "idle") openInFrame(p, E.frame.dataset.images === "1");
  }
  function onFrameMessage(e) {
    if (WEB && e.origin !== location.origin) return;
    if (typeof e.data !== "string" || e.data.indexOf('"olv":1') < 0) return;
    let msg;
    try { msg = JSON.parse(e.data); } catch (err) { return; }
    if (!msg || msg.olv !== 1) return;
    if (msg.type === "ready") {
      clearTimeout(R.frameTimer);
      if (msg.post && msg.post.id === R.selected) {
        R.framePost = msg.post;
        const inList = R.posts.find((p) => p.id === msg.post.id);
        if (inList) { inList.upvote_ratio = msg.post.upvote_ratio; inList.selftext_html = inList.selftext_html || msg.post.selftext_html; }
        renderRibbon();
      }
      setFrameState("ready");
    } else if (msg.type === "failed") {
      clearTimeout(R.frameTimer);
      E.readFail.replaceChildren(
        h("div", { class: "olv-empty-title" }, "This post couldn't be shown"),
        h("div", { class: "olv-gap" }),
        h("button", { class: "olv-btn primary", onclick: () => openOnReddit(current()) }, icon("open", 16), "Open on Reddit"));
      setFrameState("failed");
    } else if (msg.type === "key") {
      handleKey(msg.key, { preventDefault() {} });
    } else if (msg.type === "settings") {
      store.get(["olv_settings"]).then((got) => { applyStored(got); renderRibbon(); });
    }
  }

  // ------------------------------------------------- reading view (frame)
  function renderFrameView(root, data, opts) {
    const p = data.post;
    const allowed = imagesAllowed(p, opts.forceImages);
    const media = data.media.length ? data.media : (isImageUrl(p.url || "") ? [{ src: p.url }] : []);
    const anyMedia = media.length > 0 || p.has_video || hasMedia(p);
    const link = externalLink(p);
    const post = (type, extra) => { try { window.parent.postMessage(JSON.stringify(Object.assign({ olv: 1, type }, extra || {})), targetOrigin()); } catch (e) { /* ignore */ } };
    const reloadWithImages = () => {
      const u = new URL(location.href); u.searchParams.set("olv_img", "1");
      prepare(true).then(() => location.replace(u.href));
    };
    const saveSettingAndReload = () => store.set({ olv_settings: S }).then(() => prepare(true)).then(() => { post("settings"); location.reload(); });

    const chips = [];
    if (anyMedia) {
      chips.push(h("button", { class: "olv-attach", title: allowed ? "Pictures" : "Show images for this post",
        onclick: () => { if (!allowed) reloadWithImages(); else { const m = document.querySelector(".olv-media"); if (m) m.scrollIntoView({ behavior: "smooth" }); } } },
      h("span", { class: "olv-attach-ic" }, icon(p.is_video || p.has_video ? "video" : "image", 22)),
      h("span", { class: "olv-attach-text" },
        h("span", { class: "olv-attach-name" }, p.is_gallery ? `Gallery · ${media.length || "?"} images` : p.is_video || p.has_video ? "video" : fileName(isImageUrl(p.url || "") ? p.url : (media[0] && media[0].src))),
        h("span", { class: "olv-attach-size" }, allowed ? "Loaded" : "Not downloaded")),
      icon("chevron_down", 14)));
    }
    if (link) {
      chips.push(h("a", { class: "olv-attach", href: link, target: "_blank", rel: "noopener noreferrer", title: link },
        h("span", { class: "olv-attach-ic link" }, icon("link", 22)),
        h("span", { class: "olv-attach-text" }, h("span", { class: "olv-attach-name" }, p.domain), h("span", { class: "olv-attach-size" }, "Link")),
        icon("open", 14)));
    }

    const mediaBlock = anyMedia && allowed ? h("div", { class: "olv-media" + (media.length > 1 ? " gallery" : "") },
      media.map((m) => h("a", { href: m.src, target: "_blank", rel: "noopener noreferrer" }, h("img", { src: m.src, class: "olv-media-el", loading: "lazy", alt: p.title }))),
      p.is_video || p.has_video ? h("div", { class: "olv-muted small" }, "Video plays on Reddit. ", h("a", { href: permalink(p), target: "_blank", rel: "noopener" }, "Open on Reddit")) : null) : null;

    const blocked = anyMedia && !allowed ? h("div", { class: "olv-blocked" },
      h("span", null, "To save data, pictures and video in this post weren't downloaded. "),
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); reloadWithImages(); } }, "Show images"),
      " · ",
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); S.imageSubs[p.subreddit.toLowerCase()] = true; saveSettingAndReload(); } }, "Always show for r/" + p.subreddit),
      " · ",
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); S.images = "load"; saveSettingAndReload(); } }, "Turn images on everywhere")) : null;

    const card = h("div", { class: "olv-msg" },
      h("div", { class: "olv-msg-head" },
        avatar("u/" + p.author, 40),
        h("div", { class: "olv-msg-who" },
          h("div", { class: "olv-msg-from" }, "u/" + p.author,
            p.distinguished === "moderator" ? h("span", { class: "olv-badge mod" }, "MOD") : null,
            p.stickied ? h("span", { class: "olv-badge" }, "Pinned") : null,
            p.locked ? h("span", { class: "olv-badge" }, "Locked") : null),
          h("div", { class: "olv-msg-to" }, "To: ", h("span", { class: "olv-presence" }), h("span", null, "r/" + p.subreddit))),
        h("div", { class: "olv-msg-right" },
          h("div", { class: "olv-msg-actions" },
            h("span", { class: "olv-score", title: p.upvote_ratio ? Math.round(p.upvote_ratio * 100) + "% upvoted" : "" }, icon("arrow_up", 16), fmtNum(p.score)),
            h("a", { class: "olv-act", href: permalink(p), target: "_blank", rel: "noopener" }, icon("arrow_reply", 18, "purple"), "Reply"),
            h("a", { class: "olv-act", href: permalink(p), target: "_blank", rel: "noopener" }, icon("arrow_reply_all", 18, "purple"), "Reply all"),
            h("button", { class: "olv-act", onclick: () => navigator.clipboard.writeText(shareLink(p)).catch(() => {}) }, icon("arrow_forward", 18, "blue"), "Forward")),
          h("div", { class: "olv-msg-date" }, fmtFull(p.created_utc)))),
      chips.length ? h("div", { class: "olv-attachments" }, chips) : null,
      blocked, mediaBlock,
      h("div", { class: "olv-msg-body md" }, p.selftext_html ? sanitize(p.selftext_html, allowed) : (link ? h("p", null, h("a", { href: link, target: "_blank", rel: "noopener noreferrer" }, link)) : null)),
      h("div", { class: "olv-msg-sig" },
        h("div", null, h("strong", null, fmtNum(p.score) + " points"), p.upvote_ratio ? ` (${Math.round(p.upvote_ratio * 100)}% upvoted)` : "", ` · ${fmtNum(p.num_comments)} comments`),
        h("div", { class: "olv-muted" }, "Posted in r/" + p.subreddit + " by u/" + p.author + (p.created_utc ? " · " + ago(p.created_utc) : ""))));

    const tree = h("div", { class: "olv-ctree" });
    renderCommentList(tree, data.comments, p, 0, allowed);
    const comments = h("div", { class: "olv-comments" },
      h("div", { class: "olv-comments-head" }, data.comments.length ? "Conversation · " + fmtNum(p.num_comments) + " comments" : "Conversation"),
      data.comments.length ? tree : h("div", { class: "olv-muted pad" }, "No comments yet."));

    root.appendChild(h("div", { class: "olv-read-inner" },
      h("div", { class: "olv-read-head" },
        h("h1", { class: "olv-read-subject" }, p.title),
        h("a", { class: "olv-pill", href: permalink(p), target: "_blank", rel: "noopener" }, icon("open", 18), "Open on Reddit")),
      card, comments));
    document.title = p.title;
  }
  function renderCommentList(container, list, p, depth, imagesOn) {
    list.forEach((c) => {
      if (c.more) {
        container.appendChild(h("a", { class: "olv-more", href: c.href ? safeUrl(c.href) : permalink(p), target: "_blank", rel: "noopener noreferrer" },
          icon("comment", 14), c.label || (c.count ? `${c.count} more ${c.count === 1 ? "reply" : "replies"} on Reddit` : "More replies on Reddit")));
        return;
      }
      const kidsBox = h("div", { class: "olv-cmt-kids" });
      const node = h("div", { class: "olv-cmt" + (depth ? " nested" : "") },
        h("div", { class: "olv-cmt-head", onclick: () => node.classList.toggle("collapsed") },
          avatar("u/" + c.author, 24),
          h("span", { class: "olv-cmt-author" + (c.deleted ? " muted" : "") }, c.deleted ? "[deleted]" : "u/" + c.author),
          c.is_submitter ? h("span", { class: "olv-badge op" }, "OP") : null,
          c.mod ? h("span", { class: "olv-badge mod" }, "MOD") : null,
          c.stickied ? h("span", { class: "olv-badge" }, "Pinned") : null,
          h("span", { class: "olv-cmt-time" }, ago(c.created_utc)),
          h("span", { class: "olv-flex" }),
          h("span", { class: "olv-cmt-score" }, icon("arrow_up", 14), c.score_hidden || c.score == null ? "–" : fmtNum(c.score)),
          h("span", { class: "olv-cmt-toggle" }, icon("chevron_down", 14))),
        h("div", { class: "olv-cmt-body md" }, sanitize(c.body_html || "", imagesOn)),
        kidsBox);
      renderCommentList(kidsBox, c.children || [], p, depth + 1, imagesOn);
      container.appendChild(node);
    });
  }

  // ---------------------------------------------------------------- layout
  function applyLayout() {
    if (!E.app) return;
    E.app.classList.toggle("no-folders", !S.folderPane);
    E.app.classList.toggle("pane-right", S.readingPane === "right");
    E.app.classList.toggle("pane-off", S.readingPane === "off");
    E.app.classList.toggle("full-read", S.readingPane === "off" && R.fullRead && !!R.selected);
    E.app.classList.toggle("ribbon-collapsed", !!S.ribbonCollapsed);
    E.content.style.setProperty("--split", (S.split * 100).toFixed(1) + "%");
    renderRibbon();
  }
  function initSplitter() {
    let dragging = false;
    E.splitter.addEventListener("mousedown", (e) => { dragging = true; e.preventDefault(); document.body.classList.add("olv-dragging"); E.frame.style.pointerEvents = "none"; });
    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const r = E.content.getBoundingClientRect();
      const ratio = S.readingPane === "right" ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
      S.split = Math.min(0.8, Math.max(0.18, ratio));
      E.content.style.setProperty("--split", (S.split * 100).toFixed(1) + "%");
    });
    window.addEventListener("mouseup", () => {
      if (dragging) { dragging = false; document.body.classList.remove("olv-dragging"); E.frame.style.pointerEvents = ""; save(); }
    });
  }
  function renderAll() {
    applyLayout();
    renderTitlebar(); renderMenubar(); renderFolders(); renderList();
  }

  // ------------------------------------------------------------- keyboard
  const KEYS = ["ArrowDown", "ArrowUp", "j", "k", "Delete", "Backspace", "e", "f", "u", "i", "s", "o", "Enter", "r", "/", "Escape", "?"];
  function handleKey(key, e) {
    const p = current();
    switch (key) {
      case "ArrowDown": case "j": e.preventDefault(); move(1); break;
      case "ArrowUp": case "k": e.preventDefault(); move(-1); break;
      case "Delete": deletePost(p); break;
      case "Backspace": case "e": if (p) { e.preventDefault(); toggleBucket("archive", p, "Saved to Archive.", "Removed from Archive."); } break;
      case "f": toggleBucket("flagged", p, "Flagged.", "Flag cleared."); break;
      case "u": markUnread(p); break;
      case "i": setImages(S.images === "load" ? "block" : "load"); break;
      case "s": if (p && !imagesAllowed(p)) openInFrame(p, true); break;
      case "o": case "Enter": openOnReddit(p); break;
      case "r": refresh(); break;
      case "/": e.preventDefault(); E.searchInput.focus(); break;
      case "Escape": closeMenus(); if (R.fullRead) { R.fullRead = false; applyLayout(); } break;
      case "?": shortcutsDialog(); break;
      default: return;
    }
  }
  function keyAllowed(e) {
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return false;
    if (document.querySelector(".olv-overlay")) return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    return KEYS.includes(e.key);
  }
  function bindKeys() {
    document.addEventListener("keydown", (e) => { if (keyAllowed(e)) handleKey(e.key, e); });
  }

  function shortcutsDialog() {
    const rows = [["↓ / j", "Next post"], ["↑ / k", "Previous post"], ["Delete", "Delete (hide) post"], ["e / Backspace", "Archive post"],
      ["f", "Flag post"], ["u", "Mark unread"], ["i", "Images on/off everywhere"], ["s", "Show images for this post"],
      ["o / Enter", "Open on Reddit"], ["r", "Refresh"], ["/", "Search (type r/name to jump to a subreddit)"], ["?", "This list"]];
    showDialog({ title: "Keyboard shortcuts", body: h("table", { class: "olv-keys" }, rows.map(([k, d]) => h("tr", null, h("td", null, h("kbd", null, k)), h("td", null, d)))) });
  }
  function aboutDialog() {
    showDialog({ title: "About this viewer", body: h("div", { class: "olv-about" },
      h("p", null, "A mail-client style skin for old.reddit.com. It doesn't make requests of its own: it rearranges the pages Reddit already sends you, and moves between normal Reddit pages."),
      h("p", null, "With images off, Firefox stops pictures and video from downloading. You can allow them everywhere, for one subreddit, or for a single post."),
      h("p", null, "Archive, Flagged and Deleted Items are kept only in this Firefox profile. Deleting a post just hides it here."),
      h("p", { class: "olv-muted" }, "Icons: Fluent UI System Icons, MIT License.")) });
  }
  function resetDialog() {
    showDialog({ title: "Reset settings?", body: h("p", null, "This restores the default subreddit list and settings, and clears read state, Archive, Flagged and Deleted Items."),
      okLabel: "Reset", onOk: async () => {
        await store.set({ olv_settings: clone(DEFAULTS), olv_read: [], olv_local: { archive: {}, flagged: {}, deleted: {} }, olv_counts: {} });
        location.reload();
      } });
  }

  // ------------------------------------------------------------------ start
  function start(opts) {
    mode = "main";
    store = opts.storage;
    applyStored(opts.stored || {});
    const page = opts.page;
    me = page.me || "";
    pageSubs = page.subs || [];
    R.pagePosts = page.posts;
    R.posts = page.posts;
    R.next = page.next; R.prev = page.prev;
    R.folder = page.folder;
    R.pageLabel = page.label;
    R.search = page.search;
    R.sort = page.sort;
    R.topTime = page.topTime;
    if (!R.search && page.sort !== "hot") { S.sort = page.sort; S.topTime = page.topTime; }
    if (R.folder.startsWith("r:")) {
      const known = S.subs.find((s) => s.toLowerCase() === R.folder.slice(2).toLowerCase());
      if (known) R.folder = "r:" + known;
    }
    const hash = decodeURIComponent((location.hash || "").slice(1));
    let openPermalink = null;
    if (hash.startsWith("olv=") && isLocal(hash.slice(4))) R.folder = hash.slice(4);
    if (hash.startsWith("olv_open=")) openPermalink = hash.slice(9);
    loadLocal();
    updateCount();
    buildShell(opts.root);
    bindKeys();
    renderAll();
    if (openPermalink) {
      const m = openPermalink.match(/\/comments\/([a-z0-9]+)/i);
      const id = m ? m[1] : "post";
      const inList = R.posts.find((p) => p.id === id);
      if (inList) selectPost(id, { keepList: true });
      else {
        R.selected = id;
        R.framePost = { id, permalink: openPermalink, subreddit: (openPermalink.match(/\/r\/([^/]+)/) || [])[1] || "", title: "", author: "" };
        openInFrame(R.framePost);
      }
      try { history.replaceState(null, "", location.pathname + location.search); } catch (e) { /* ignore */ }
    }
    save();
  }

  function startFrame(opts) {
    mode = "frame";
    store = opts.storage;
    applyStored(opts.stored || {});
    const data = opts.data;
    const forceImages = new URLSearchParams(location.search).get("olv_img") === "1";
    const root = h("div", { id: "olv-frame" });
    opts.root.appendChild(root);
    renderFrameView(root, data, { forceImages });
    document.addEventListener("keydown", (e) => {
      if (!keyAllowed(e) || e.key === "/" || e.key === "Enter") return;
      if (["ArrowDown", "ArrowUp"].includes(e.key)) return; // let the reading pane scroll
      window.parent.postMessage(JSON.stringify({ olv: 1, type: "key", key: e.key }), targetOrigin());
    });
    window.parent.postMessage(JSON.stringify({ olv: 1, type: "ready", post: data.post }), targetOrigin());
  }

  function frameFailed() {
    try { window.parent.postMessage(JSON.stringify({ olv: 1, type: "failed" }), targetOrigin()); } catch (e) { /* ignore */ }
  }

  return { start, startFrame, frameFailed, config };
})();
