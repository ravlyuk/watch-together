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

const STATUS_POLL_INTERVAL_MS = 1000;
let statusPollHandle = null;

async function loadSettings() {
  const { serverUrl, roomId, enabled } = await chrome.storage.sync.get([
    "serverUrl",
    "roomId",
    "enabled",
  ]);
  serverUrlInput.value = serverUrl || "wss://watch-together.ravliuk.top";
  roomIdInput.value = roomId || "";
  renderConnectionState(Boolean(enabled));
}

function renderConnectionState(enabled) {
  toggleButton.textContent = enabled ? "Disconnect" : "Connect";
  toggleButton.classList.toggle("connected", enabled);
  statusEl.textContent = enabled ? "Connecting…" : "Disconnected";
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
    statusEl.textContent = "Waiting for extension on this page…";
    detailVideoEl.textContent = "not found yet";
    detailVideoEl.className = "warn";
    detailMembersEl.textContent = "—";
    detailLatencyEl.textContent = "—";
    return;
  }

  statusEl.textContent = result.connected
    ? "Connected (syncing)"
    : result.hasVideo
    ? "Found video, connecting…"
    : "Looking for a video on this page…";

  detailVideoEl.textContent = result.hasVideo ? "yes" : "no";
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

generateRoomButton.addEventListener("click", async () => {
  try {
    const base = serverUrlInput.value.trim().replace(/^ws/, "http");
    const response = await fetch(`${base.replace(/\/$/, "")}/rooms/new`);
    const data = await response.json();
    roomIdInput.value = data.room_id;
  } catch (error) {
    statusEl.textContent = "Could not reach server for a new room code";
  }
});

toggleButton.addEventListener("click", async () => {
  const { enabled } = await chrome.storage.sync.get(["enabled"]);
  const nextEnabled = !enabled;

  if (nextEnabled) {
    const rawServerUrl = serverUrlInput.value.trim();
    const roomId = roomIdInput.value.trim();
    if (!rawServerUrl || !roomId) {
      statusEl.textContent = "Enter both a server URL and a room code";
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
