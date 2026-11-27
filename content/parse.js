/* Reads posts and comments out of old.reddit.com pages that Reddit has already rendered.
   No network requests are made here. */
var OLVParse = (function () {
  "use strict";

  function text(el) { return el ? el.textContent.replace(/\s+/g, " ").trim() : ""; }
  function idOf(fullname) { return (fullname || "").replace(/^t\d_/, ""); }
  function abs(u) {
    if (!u) return null;
    try { return new URL(u, location.origin).href; } catch (e) { return null; }
  }
  function num(v) { const n = Number(String(v == null ? "" : v).replace(/[^\d.-]/g, "")); return isNaN(n) ? 0 : n; }
  function timeOf(el) {
    const t = el && el.querySelector("time[datetime]");
    if (!t) return 0;
    const ms = Date.parse(t.getAttribute("datetime"));
    return isNaN(ms) ? 0 : Math.floor(ms / 1000);
  }
  function mdFrom(htmlString) {
    if (!htmlString) return null;
    const doc = new DOMParser().parseFromString(htmlString, "text/html");
    return doc.querySelector(".md");
  }
  function snippetOf(md) { return md ? md.textContent.replace(/\s+/g, " ").trim().slice(0, 240) : ""; }

  function pageType(doc) {
    const b = doc.body;
    if (!b) return null;
    const c = b.classList;
    if (c.contains("comments-page")) return "comments";
    if (c.contains("search-page")) return "search";
    if (c.contains("listing-page") && doc.getElementById("siteTable")) return "listing";
    return null;
  }

  // A post ("thing") in a normal listing or at the top of a comments page.
  function parseThing(t) {
    if (!t) return null;
    const d = (n) => t.getAttribute("data-" + n);
    const fullname = d("fullname") || "";
    if (!fullname.startsWith("t3_")) return null;
    if (d("promoted") === "true" || t.classList.contains("promoted")) return null;

    const titleA = t.querySelector("a.title");
    const flair = t.querySelector(".linkflairlabel");
    let md = t.querySelector(".expando .usertext-body .md");
    if (!md) {
      const cached = t.querySelector(".expando[data-cachedhtml]");
      if (cached) md = mdFrom(cached.getAttribute("data-cachedhtml"));
    }
    const domain = d("domain") || "";
    const permalink = d("permalink") || (titleA && titleA.getAttribute("href")) || "";
    const ts = num(d("timestamp"));
    const scoreEl = t.querySelector(".score.unvoted");
    let score = d("score") != null ? num(d("score")) : num(scoreEl && scoreEl.getAttribute("title"));
    const authorA = t.querySelector(".tagline .author");

    return {
      id: idOf(fullname),
      name: fullname,
      subreddit: d("subreddit") || "",
      author: d("author") || text(authorA) || "[deleted]",
      title: text(titleA),
      created_utc: ts ? Math.floor(ts / 1000) : timeOf(t),
      permalink: permalink.replace(/^https?:\/\/[^/]+/, ""),
      url: abs(d("url") || permalink),
      domain,
      is_self: domain.startsWith("self.") || t.classList.contains("self"),
      selftext_html: md ? md.outerHTML : null,
      snippet: snippetOf(md),
      link_flair_text: flair ? (flair.getAttribute("title") || text(flair)) : null,
      over_18: d("nsfw") === "true" || t.classList.contains("over18"),
      spoiler: d("spoiler") === "true" || t.classList.contains("spoiler"),
      score,
      num_comments: num(d("comments-count")),
      stickied: t.classList.contains("stickied"),
      is_gallery: d("is-gallery") === "true",
      is_video: domain === "v.redd.it",
      locked: t.classList.contains("locked"),
      distinguished: authorA && authorA.classList.contains("moderator") ? "moderator" : null,
    };
  }

  // A result on old reddit's search page (different markup).
  function parseSearchResult(r) {
    const fullname = r.getAttribute("data-fullname") || "";
    if (!fullname.startsWith("t3_")) return null;
    const titleA = r.querySelector("a.search-title");
    const comments = r.querySelector("a.search-comments");
    const sub = r.querySelector(".search-subreddit-link");
    const author = r.querySelector(".search-author .author");
    const link = r.querySelector(".search-link");
    const flair = r.querySelector(".linkflairlabel");
    const md = r.querySelector(".search-expando .md");
    const permalink = comments ? comments.getAttribute("href") : (titleA ? titleA.getAttribute("href") : "");
    const url = link ? link.getAttribute("href") : (titleA ? titleA.getAttribute("href") : permalink);
    let domain = "";
    try { domain = new URL(url, location.origin).hostname; } catch (e) { /* ignore */ }
    const isSelf = !link;
    return {
      id: idOf(fullname),
      name: fullname,
      subreddit: text(sub).replace(/^r\//, ""),
      author: text(author) || "[deleted]",
      title: text(titleA),
      created_utc: timeOf(r),
      permalink: (permalink || "").replace(/^https?:\/\/[^/]+/, ""),
      url: abs(url),
      domain: isSelf ? "self." + text(sub).replace(/^r\//, "") : domain,
      is_self: isSelf,
      selftext_html: md ? md.outerHTML : null,
      snippet: snippetOf(md),
      link_flair_text: flair ? (flair.getAttribute("title") || text(flair)) : null,
      over_18: !!r.querySelector(".nsfw-stamp"),
      spoiler: !!r.querySelector(".spoiler-stamp"),
      score: num(text(r.querySelector(".search-score"))),
      num_comments: num(text(comments)),
      stickied: false,
      is_gallery: false,
      is_video: domain === "v.redd.it",
    };
  }

  function sortFromPath(path) {
    const m = path.match(/\/(hot|new|top|rising|controversial)\/?$/);
    return m ? m[1] : "hot";
  }

  // Everything the main view needs from a listing or search page.
  function parsePage(doc, loc) {
    const type = pageType(doc);
    const params = new URLSearchParams(loc.search);
    const path = loc.pathname;
    let posts = [];
    if (type === "search") {
      doc.querySelectorAll(".search-result.search-result-link").forEach((r) => { const p = parseSearchResult(r); if (p) posts.push(p); });
    } else {
      doc.querySelectorAll("#siteTable > .thing.link").forEach((t) => { const p = parseThing(t); if (p) posts.push(p); });
    }
    const seen = new Set();
    posts = posts.filter((p) => !seen.has(p.id) && seen.add(p.id));

    const nextA = doc.querySelector(".nav-buttons .next-button a, .search-result-listing + .nav-buttons .next-button a");
    const prevA = doc.querySelector(".nav-buttons .prev-button a");

    let folder = "page";
    const sm = path.match(/^\/r\/([A-Za-z0-9_+.-]+)/);
    if (type === "search") folder = sm ? "r:" + sm[1] : "home";
    else if (path === "/" || /^\/(hot|new|top|rising|controversial)\/?$/.test(path)) folder = "home";
    else if (sm && sm[1].toLowerCase() === "popular") folder = "popular";
    else if (sm && sm[1].toLowerCase() === "all") folder = "all";
    else if (sm) folder = "r:" + sm[1];

    const pagename = text(doc.querySelector(".pagename a, .pagename"));
    const userA = doc.querySelector("#header-bottom-right .user a");
    const loggedIn = doc.body.classList.contains("loggedin");

    const subs = [];
    doc.querySelectorAll("#sr-header-area .drop-choices a.choice, #sr-bar a").forEach((a) => {
      const m = (a.getAttribute("href") || "").match(/\/r\/([A-Za-z0-9_]+)\/?$/);
      if (m && !["popular", "all", "random", "friends", "mod", "randnsfw", "myrandom", "users"].includes(m[1].toLowerCase())) {
        if (!subs.some((s) => s.toLowerCase() === m[1].toLowerCase())) subs.push(m[1]);
      }
    });

    return {
      type,
      posts,
      next: nextA ? nextA.getAttribute("href") : null,
      prev: prevA ? prevA.getAttribute("href") : null,
      folder,
      label: pagename,
      sort: type === "search" ? "relevance" : sortFromPath(path),
      topTime: params.get("t") || "day",
      search: type === "search" ? { q: params.get("q") || "", sub: sm ? sm[1] : null } : null,
      me: loggedIn ? text(userA) : "",
      subs,
    };
  }

  function parseComments(table) {
    const out = [];
    if (!table) return out;
    Array.from(table.children).forEach((t) => {
      if (!t.classList || !t.classList.contains("thing")) {
        const deep = t.classList && t.classList.contains("deepthread") ? t.querySelector("a") : null;
        if (deep) out.push({ more: true, count: 0, href: deep.getAttribute("href"), label: "Continue this thread" });
        return;
      }
      if (t.classList.contains("morechildren")) {
        const a = t.querySelector("a");
        const m = text(a).match(/(\d+)/);
        out.push({ more: true, count: m ? Number(m[1]) : 0 });
        return;
      }
      if (!t.classList.contains("comment")) return;
      const entry = t.querySelector(":scope > .entry");
      const tag = entry ? entry.querySelector(".tagline") : null;
      const authorA = tag ? tag.querySelector(".author") : null;
      const scoreEl = tag ? tag.querySelector(".score.unvoted") : null;
      const md = entry ? (entry.querySelector(":scope > form .usertext-body .md") || entry.querySelector(".usertext-body .md")) : null;
      const kids = t.querySelector(":scope > .child > .sitetable");
      const deleted = t.classList.contains("deleted") || !authorA;
      out.push({
        author: t.getAttribute("data-author") || text(authorA) || "[deleted]",
        deleted,
        is_submitter: !!(authorA && authorA.classList.contains("submitter")),
        mod: !!(authorA && authorA.classList.contains("moderator")),
        stickied: t.classList.contains("stickied"),
        score_hidden: !!(tag && tag.querySelector(".score-hidden")),
        score: scoreEl ? num(scoreEl.getAttribute("title")) : null,
        created_utc: timeOf(tag),
        body_html: md ? md.outerHTML : "<p>[deleted]</p>",
        children: parseComments(kids),
      });
    });
    return out;
  }

  // The post, its pictures and its comments on a comments page.
  function parseCommentsPage(doc) {
    const t = doc.querySelector("#siteTable > .thing.link") || doc.querySelector(".thing.link");
    const post = parseThing(t);
    if (!post) return null;
    const media = [];
    if (t) {
      t.querySelectorAll(".expando img, .media-preview-content img, .gallery-tile img").forEach((img) => {
        const src = img.getAttribute("src") || img.getAttribute("data-src");
        const u = abs(src);
        if (u && !/thumbs\.redditmedia|\/static\//.test(u) && !media.some((m) => m.src === u)) media.push({ src: u });
      });
      post.has_video = !!t.querySelector("[data-hls-url], .reddit-video-player-root, video");
    }
    const ratio = text(doc.querySelector(".linkinfo .upvoted")).match(/(\d+)\s*%/);
    if (ratio) post.upvote_ratio = Number(ratio[1]) / 100;
    const commentRoot = doc.querySelector(".commentarea > .sitetable");
    return { post, media, comments: parseComments(commentRoot) };
  }

  return { pageType, parsePage, parseCommentsPage, parseThing };
})();
