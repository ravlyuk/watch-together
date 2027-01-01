const serverUrlInput = document.getElementById("server-url");
const roomIdInput = document.getElementById("room-id");
const generateRoomButton = document.getElementById("generate-room");
const toggleButton = document.getElementById("toggle-connection");
const statusEl = document.getElementById("status");
const statusDetailsEl = document.getElementById("status-details");
const detailVideoEl = document.getElementById("detail-video");
const detailMembersEl = document.getElementById("detail-members");
const detailLatencyEl = document.getElementById("detail-latency");
const serverUrlHintEl = document.getElementById("server-url-hint");
const langSwitch = document.getElementById("lang-switch");

const STATUS_POLL_INTERVAL_MS = 1000;
const LANGUAGE_STORAGE_KEY = "language";
let statusPollHandle = null;
let currentLanguage = "uk";
let isConnected = false;
let lastStatusKey = "disconnected";

const I18N = {
  uk: {
    languageLabel: "Мова",
    serverLabel: "Сервер синхронізації",
    serverHint: "Відключіться, щоб змінити сервер.",
    roomLabel: "Код кімнати",
    roomPlaceholder: "a1b2c3d4",
    newRoom: "Новий",
    newRoomTitle: "Згенерувати новий код кімнати",
    connect: "Підключити",
    disconnect: "Відключити",
    connecting: "Підключення…",
    disconnected: "Відключено",
    videoFound: "Відео знайдено",
    membersInRoom: "Учасників у кімнаті",
    latency: "Затримка",
    hint: "Відкрийте ту саму сторінку з відео, що й друг, поділіться цим кодом кімнати, і обидва натисніть Підключити. Голосовий дзвінок окремо (Discord/WhatsApp тощо) — тут синхронізуються лише play/pause/seek.",
    waitingForExtension: "Чекаємо на розширення на цій сторінці…",
    notFoundYet: "ще не знайдено",
    connectedSyncing: "Підключено (синхронізація)",
    foundVideoConnecting: "Відео знайдено, підключення…",
    lookingForVideo: "Шукаємо відео на цій сторінці…",
    yes: "так",
    no: "ні",
    roomCreateFailed: "Не вдалося отримати новий код кімнати з сервера",
    missingFields: "Вкажіть і адресу сервера, і код кімнати",
  },
  en: {
    languageLabel: "Language",
    serverLabel: "Sync server",
    serverHint: "Disconnect to change the server.",
    roomLabel: "Room code",
    roomPlaceholder: "e.g. a1b2c3d4",
    newRoom: "New",
    newRoomTitle: "Generate a new room code",
    connect: "Connect",
    disconnect: "Disconnect",
    connecting: "Connecting…",
    disconnected: "Disconnected",
    videoFound: "Video found",
    membersInRoom: "Members in room",
    latency: "Latency",
    hint: "Open the same video page as your friend, share this room code with them, and both click Connect. Voice call happens separately (Discord/WhatsApp/etc.) — this only syncs play/pause/seek.",
    waitingForExtension: "Waiting for extension on this page…",
    notFoundYet: "not found yet",
    connectedSyncing: "Connected (syncing)",
    foundVideoConnecting: "Found video, connecting…",
    lookingForVideo: "Looking for a video on this page…",
    yes: "yes",
    no: "no",
    roomCreateFailed: "Could not reach server for a new room code",
    missingFields: "Enter both a server URL and a room code",
  },
};

function t(key) {
  return (I18N[currentLanguage] || I18N.uk)[key] || I18N.uk[key] || key;
}

function applyTranslations() {
  document.documentElement.lang = currentLanguage;
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = t(element.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
    element.setAttribute("placeholder", t(element.getAttribute("data-i18n-placeholder")));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((element) => {
    element.setAttribute("title", t(element.getAttribute("data-i18n-title")));
  });
  langSwitch.setAttribute("aria-label", t("languageLabel"));
  langSwitch.querySelectorAll("[data-lang]").forEach((button) => {
    button.classList.toggle("active", button.getAttribute("data-lang") === currentLanguage);
  });
  renderConnectionState(isConnected);
  if (isConnected) pollStatus();
  else statusEl.textContent = t(lastStatusKey);
}

async function loadSettings() {
  const { serverUrl, roomId, enabled, language } = await chrome.storage.sync.get([
    "serverUrl",
    "roomId",
    "enabled",
    LANGUAGE_STORAGE_KEY,
  ]);
  currentLanguage = language === "en" ? "en" : "uk";
  serverUrlInput.value = serverUrl || "wss://watch-together.ravliuk.top";
  roomIdInput.value = roomId || "";
  isConnected = Boolean(enabled);
  applyTranslations();
}

function renderConnectionState(enabled) {
  isConnected = enabled;
  toggleButton.textContent = enabled ? t("disconnect") : t("connect");
  toggleButton.classList.toggle("connected", enabled);
  lastStatusKey = enabled ? "connecting" : "disconnected";
  statusEl.textContent = t(lastStatusKey);
  statusDetailsEl.classList.toggle("hidden", !enabled);
  serverUrlInput.disabled = enabled;
  serverUrlHintEl.classList.toggle("hidden", !enabled);
  if (!enabled) stopStatusPolling();
  else startStatusPolling();
}

async function getActiveTabId() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

function requestStatusFromFrame(tabId, frameId) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: "get_status" }, { frameId }, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(response);
    });
  });
}

async function queryBestStatus(tabId) {
  let frames;
  try {
    frames = await chrome.webNavigation.getAllFrames({ tabId });
  } catch {
    frames = [{ frameId: 0 }];
  }
  const responses = await Promise.all(
    frames.map((frame) => requestStatusFromFrame(tabId, frame.frameId))
  );
  const valid = responses.filter(Boolean);
  return valid.find((r) => r.connected) || valid.find((r) => r.hasVideo) || valid[0] || null;
}

function classifyLatency(latencyMs) {
  if (latencyMs == null) return "warn";
  if (latencyMs < 150) return "good";
  if (latencyMs < 400) return "warn";
  return "bad";
}

async function pollStatus() {
  const tabId = await getActiveTabId();
  if (tabId == null) return;
  const result = await queryBestStatus(tabId);

  if (!result) {
    statusEl.textContent = t("waitingForExtension");
    detailVideoEl.textContent = t("notFoundYet");
    detailVideoEl.className = "warn";
    detailMembersEl.textContent = "—";
    detailLatencyEl.textContent = "—";
    return;
  }

  statusEl.textContent = result.connected
    ? t("connectedSyncing")
    : result.hasVideo
    ? t("foundVideoConnecting")
    : t("lookingForVideo");

  detailVideoEl.textContent = result.hasVideo ? t("yes") : t("no");
  detailVideoEl.className = result.hasVideo ? "good" : "warn";

  detailMembersEl.textContent = result.connected ? String(result.memberCount) : "—";

  detailLatencyEl.textContent = result.latencyMs != null ? `${result.latencyMs} ms` : "—";
  detailLatencyEl.className = classifyLatency(result.latencyMs);
}

function startStatusPolling() {
  stopStatusPolling();
  pollStatus();
  statusPollHandle = setInterval(pollStatus, STATUS_POLL_INTERVAL_MS);
}

function stopStatusPolling() {
  if (statusPollHandle) clearInterval(statusPollHandle);
  statusPollHandle = null;
}

async function httpToWsUrl(serverUrl) {
  return serverUrl.replace(/^http/, "ws");
}

langSwitch.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-lang]");
  if (!button) return;
  currentLanguage = button.getAttribute("data-lang") === "en" ? "en" : "uk";
  await chrome.storage.sync.set({ [LANGUAGE_STORAGE_KEY]: currentLanguage });
  applyTranslations();
});

generateRoomButton.addEventListener("click", async () => {
  try {
    const base = serverUrlInput.value.trim().replace(/^ws/, "http");
    const response = await fetch(`${base.replace(/\/$/, "")}/rooms/new`);
    const data = await response.json();
    roomIdInput.value = data.room_id;
  } catch (error) {
    lastStatusKey = "roomCreateFailed";
    statusEl.textContent = t("roomCreateFailed");
  }
});

toggleButton.addEventListener("click", async () => {
  const { enabled } = await chrome.storage.sync.get(["enabled"]);
  const nextEnabled = !enabled;

  if (nextEnabled) {
    const rawServerUrl = serverUrlInput.value.trim();
    const roomId = roomIdInput.value.trim();
    if (!rawServerUrl || !roomId) {
      lastStatusKey = "missingFields";
      statusEl.textContent = t("missingFields");
      return;
    }
    await chrome.storage.sync.set({
      serverUrl: await httpToWsUrl(rawServerUrl),
      roomId,
      enabled: true,
    });
  } else {
    await chrome.storage.sync.set({ enabled: false });
  }

  renderConnectionState(nextEnabled);
});

loadSettings();
