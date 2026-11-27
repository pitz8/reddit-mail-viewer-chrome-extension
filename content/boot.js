// Runs on every old.reddit.com page. When the viewer is on, it waits for Reddit's
// own page to finish loading, reads the posts out of it, and swaps in the mail layout.
(function () {
  "use strict";
  if (window.__olvBooted) return;
  const ext = typeof browser !== "undefined" ? browser : chrome;
  // Newer Chrome also defines `browser`, so detect Firefox by its extension URL scheme.
  const isChrome = !ext.runtime.getURL("").startsWith("moz-extension:");
  window.__olvBooted = true;

  const params = new URLSearchParams(location.search);
  const inFrame = window.top !== window;
  const isViewerFrame = inFrame && params.has("olv_frame");
  if (inFrame && !isViewerFrame) return;

  const root = document.documentElement;
  if (root) root.classList.add("olv-pending");
  let done = false;
  const reveal = () => { if (!done) { done = true; document.documentElement.classList.remove("olv-pending"); } };
  const failsafe = setTimeout(reveal, 10000);

  const domReady = new Promise((resolve) => {
    if (document.readyState !== "loading") resolve();
    else document.addEventListener("DOMContentLoaded", resolve, { once: true });
  });
  const stored = ext.storage.local.get(["olv_enabled", "olv_settings", "olv_read", "olv_local", "olv_counts"]);

  if (isChrome) {
    // Chrome: ask the background to allow or block pictures for this tab before a post loads.
    OLV.config.prepareFrame = (allow) => ext.runtime.sendMessage({ type: "olv-tab-images", allow: !!allow });
  }

  Promise.all([stored, domReady]).then(([st]) => {
    try {
      const enabled = st.olv_enabled !== false;
      if (!enabled && !isViewerFrame) return reveal();
      if (params.get("olv") === "0" && !isViewerFrame) return reveal();
      const type = OLVParse.pageType(document);

      if (isViewerFrame) {
        const data = type === "comments" ? OLVParse.parseCommentsPage(document) : null;
        if (!data) { reveal(); OLV.frameFailed(); return; }
        const body = takeOver(true);
        OLV.startFrame({ root: body, storage: ext.storage.local, stored: st, data });
        return;
      }

      if (type === "comments") {
        // Open the post inside the viewer, in its subreddit, instead of the bare page.
        const data = OLVParse.parseCommentsPage(document);
        if (data && data.post && data.post.subreddit) {
          location.replace("/r/" + data.post.subreddit + "/#olv_open=" + encodeURIComponent(data.post.permalink));
          return;
        }
        return reveal();
      }

      if (type === "listing" || type === "search") {
        const page = OLVParse.parsePage(document, location);
        const body = takeOver(false);
        OLV.start({ root: body, storage: ext.storage.local, stored: st, page });
        return;
      }

      reveal(); // login, settings, wiki, inbox, blocked pages...: leave untouched
    } catch (e) {
      console.error("[Reddit Mail View]", e);
      reveal();
    } finally {
      clearTimeout(failsafe);
    }
  });

  function takeOver(frame) {
    // Remove Reddit's styles (including custom subreddit CSS) and content.
    document.querySelectorAll('link[rel~="stylesheet"], style').forEach((n) => n.remove());
    const body = document.body;
    while (body.firstChild) body.removeChild(body.firstChild);
    for (const a of Array.from(body.attributes)) body.removeAttribute(a.name);
    const html = document.documentElement;
    html.className = frame ? "olv olv-frame" : "olv";
    html.removeAttribute("style");
    let icon = document.querySelector('link[rel~="icon"]');
    if (!frame) {
      document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"]').forEach((n) => n.remove());
      icon = document.createElement("link");
      icon.rel = "icon";
      icon.href = ext.runtime.getURL("icons/icon.svg");
      document.head.appendChild(icon);
    }
    done = true;
    return body;
  }
})();
