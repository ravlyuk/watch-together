// Service worker: only responsible for seeding default settings on install.
// The actual sync connection lives in content_script.js because a MV3
// service worker can be killed mid-session, which would drop playback sync.

const DEFAULT_SETTINGS = {
  serverUrl: "wss://watch-together-sync.fly.dev",
  roomId: "",
  enabled: false,
};

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.sync.get(Object.keys(DEFAULT_SETTINGS));
  const missingDefaults = Object.fromEntries(
    Object.entries(DEFAULT_SETTINGS).filter(([key]) => !(key in existing))
  );
  if (Object.keys(missingDefaults).length > 0) {
    await chrome.storage.sync.set(missingDefaults);
  }
});
