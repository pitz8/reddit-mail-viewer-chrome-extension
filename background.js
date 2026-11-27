// Chrome (Manifest V3) background: toolbar button + the "images off" switch.
// Chrome extensions can't inspect each request, so images are controlled with
// declarativeNetRequest rules:
//   - one rule blocks pictures/video requested by old.reddit.com while images are off;
//   - a per-tab rule allows them while a post that may show images is open
//     ("Show images", subreddits marked "always"), or on a normal page opened with ?olv=0.
const OLD = "https://old.reddit.com";
const BLOCK_RULE = 1;
const MEDIA_TYPES = ["image", "media"];
const MEDIA_DOMAINS = ["redd.it", "redditmedia.com", "redditstatic.com", "reddit.com", "imgur.com"];

async function readState() {
  const st = await chrome.storage.local.get(["olv_settings", "olv_enabled"]);
  return {
    enabled: st.olv_enabled !== false,
    imagesOn: !!(st.olv_settings && st.olv_settings.images === "load"),
  };
}

async function syncRules() {
  const s = await readState();
  const block = s.enabled && !s.imagesOn;
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [BLOCK_RULE],
    addRules: block ? [{
      id: BLOCK_RULE,
      priority: 1,
      action: { type: "block" },
      condition: { initiatorDomains: ["old.reddit.com"], requestDomains: MEDIA_DOMAINS, resourceTypes: MEDIA_TYPES },
    }] : [],
  });
  chrome.action.setTitle({ title: s.enabled ? "Reddit Mail View is on (click to show normal Reddit)" : "Reddit Mail View is off (click to turn on)" });
  chrome.action.setBadgeText({ text: s.enabled ? "" : "off" });
  chrome.action.setBadgeBackgroundColor({ color: "#616161" });
}

function tabRuleId(tabId) { return 100000 + tabId; }
async function setTabAllowed(tabId, allow) {
  if (tabId == null || tabId < 0) return;
  const id = tabRuleId(tabId);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: allow ? [{
      id,
      priority: 2,
      action: { type: "allow" },
      condition: { tabIds: [tabId], initiatorDomains: ["old.reddit.com"], requestDomains: MEDIA_DOMAINS, resourceTypes: MEDIA_TYPES },
    }] : [],
  });
}

chrome.runtime.onInstalled.addListener(syncRules);
chrome.runtime.onStartup.addListener(syncRules);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && (changes.olv_settings || changes.olv_enabled)) syncRules();
});

// The reading pane asks for images to be allowed/blocked before each post loads.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "olv-tab-images" && sender.tab) {
    setTabAllowed(sender.tab.id, msg.allow).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  return false;
});

// New page in a tab: reset to blocked (or allowed for normal pages opened with ?olv=0).
chrome.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId !== 0) return;
  let allow = false;
  try { allow = new URL(d.url).searchParams.get("olv") === "0"; } catch (e) { /* ignore */ }
  setTabAllowed(d.tabId, allow);
}, { url: [{ hostEquals: "old.reddit.com" }] });

chrome.tabs.onRemoved.addListener((tabId) => { setTabAllowed(tabId, false); });

// Toolbar button: same behaviour as the Firefox version.
chrome.action.onClicked.addListener(async (tab) => {
  const s = await readState();
  let url = null;
  try { url = tab.url ? new URL(tab.url) : null; } catch (e) { /* ignore */ }
  if (url && url.hostname === "old.reddit.com") {
    await chrome.storage.local.set({ olv_enabled: !s.enabled });
    url.searchParams.delete("olv");
    await chrome.tabs.update(tab.id, { url: url.href });
    return;
  }
  await chrome.storage.local.set({ olv_enabled: true });
  if (url && /(^|\.)reddit\.com$/.test(url.hostname)) {
    await chrome.tabs.update(tab.id, { url: OLD + url.pathname + url.search });
  } else {
    await chrome.tabs.create({ url: OLD + "/" });
  }
});
