// Generic playback-sync content script.
//
// Runs in every frame of every page (including cross-origin embedded
// players, e.g. iframe-based video hosts) so it can find whichever frame
// actually owns the <video> element. It never reads/copies the video
// stream itself -- only listens to play/pause/seeking events on the
// element and relays tiny control messages through the sync server.

(() => {
  const RECONNECT_DELAY_MS = 2000;
  const SEEK_ECHO_THRESHOLD_SECONDS = 0.75;
  const PING_INTERVAL_MS = 5000;
  const HEARTBEAT_INTERVAL_MS = 4000;
  // Below this, a difference is just normal jitter/rounding -- correcting it
  // would cause a visible micro-stutter for no perceptible benefit.
  const DRIFT_CORRECTION_THRESHOLD_SECONDS = 1.0;
  const MUTATION_DEBOUNCE_MS = 300;
  const MIN_VIDEO_AREA_PX = 120 * 90; // filters out hidden/1x1 ad & tracking videos

  let settings = { serverUrl: "wss://watch-together-sync.fly.dev", roomId: "", enabled: false };
  let socket = null;
  let trackedVideo = null;
  let clientId = null;
  let ignoreNextLocalEvent = false;
  let latencyOffsetMs = 0;
  let pingIntervalHandle = null;
  let heartbeatIntervalHandle = null;
  let reconnectTimeoutHandle = null;
  let mutationDebounceHandle = null;

  // A single frame must never have more than one live socket. Without this,
  // a WebSocket sitting in CONNECTING state plus a MutationObserver retry
  // (or an overlapping reconnect) can each spawn their own socket, each one
  // joining the room as a separate "member" and each echoing every local
  // play/pause/seek -- the exact bug that inflated the member count and
  // caused runaway latency in practice.
  const attachedVideos = new WeakSet();

  // Surfaced to the popup on request via chrome.runtime messaging.
  const status = {
    connected: false,
    hasVideo: false,
    roomId: "",
    memberCount: 0,
    latencyMs: null,
  };

  function updateStatus(patch) {
    Object.assign(status, patch);
  }

  function log(...args) {
    console.debug("[watch-together]", ...args);
  }

  async function loadSettings() {
    const stored = await chrome.storage.sync.get(["serverUrl", "roomId", "enabled"]);
    settings = { ...settings, ...stored };
  }

  function findCandidateVideo() {
    const videos = Array.from(document.querySelectorAll("video")).filter(
      (video) => video.clientWidth * video.clientHeight >= MIN_VIDEO_AREA_PX
    );
    if (videos.length === 0) return null;
    // Prefer the video with the largest rendered area -- the real player,
    // as opposed to hidden ad/preview videos some sites also embed.
    return videos.reduce((largest, current) => {
      const currentArea = current.clientWidth * current.clientHeight;
      const largestArea = largest.clientWidth * largest.clientHeight;
      return currentArea > largestArea ? current : largest;
    });
  }

  function attachVideoListeners(video) {
    if (attachedVideos.has(video)) return;
    attachedVideos.add(video);
    video.addEventListener("play", () => sendPlaybackEvent("play", video));
    video.addEventListener("pause", () => sendPlaybackEvent("pause", video));
    video.addEventListener("seeked", () => sendPlaybackEvent("seek", video));
    log("attached to video element", video);
  }

  function sendPlaybackEvent(action, video) {
    if (ignoreNextLocalEvent) {
      ignoreNextLocalEvent = false;
      return;
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({
        type: "event",
        action,
        current_time_seconds: video.currentTime,
        playback_rate: video.playbackRate || 1.0,
      })
    );
  }

  // Play/pause/seek only correct drift at those transitions. If a video
  // silently stalls/rebuffers for a few seconds mid-playback (no "pause"
  // DOM event fires for that), the two sides slowly drift apart with
  // nothing to notice or fix it. A periodic heartbeat closes that gap.
  function sendHeartbeat(video) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (video.paused) return;
    socket.send(
      JSON.stringify({
        type: "event",
        action: "heartbeat",
        current_time_seconds: video.currentTime,
        playback_rate: video.playbackRate || 1.0,
      })
    );
  }

  function estimateRemoteTimeNow(message) {
    const elapsedSinceServerMs = Date.now() - message.server_sent_at_ms + latencyOffsetMs;
    const isLikelyPlaying = message.action === "play" || message.action === "heartbeat";
    return isLikelyPlaying
      ? message.current_time_seconds + (Math.max(elapsedSinceServerMs, 0) / 1000) * message.playback_rate
      : message.current_time_seconds;
  }

  function applyRemoteSync(message) {
    const video = trackedVideo;
    if (!video) return;

    if (message.action === "heartbeat") {
      // Never force a video that's intentionally paused locally (e.g. the
      // user paused for their own buffering) to jump around or resume --
      // heartbeats only correct position drift while both sides are playing.
      if (video.paused) return;
      const expectedTime = estimateRemoteTimeNow(message);
      if (Math.abs(video.currentTime - expectedTime) > DRIFT_CORRECTION_THRESHOLD_SECONDS) {
        ignoreNextLocalEvent = true;
        video.currentTime = expectedTime;
        log(`corrected drift by ${(expectedTime - video.currentTime).toFixed(2)}s`);
      }
      return;
    }

    const compensatedTime = estimateRemoteTimeNow(message);

    ignoreNextLocalEvent = true;
    if (Math.abs(video.currentTime - compensatedTime) > SEEK_ECHO_THRESHOLD_SECONDS) {
      video.currentTime = compensatedTime;
    }
    if (video.playbackRate !== message.playback_rate) {
      video.playbackRate = message.playback_rate;
    }

    if (message.action === "play") {
      video.play().catch((error) => log("remote play() blocked", error));
    } else if (message.action === "pause") {
      video.pause();
    }
  }

  function connect() {
    if (!settings.enabled || !settings.roomId) return;
    const video = findCandidateVideo();
    if (!video) {
      // No video in this frame yet; a MutationObserver below will retry.
      return;
    }
    // Guard against CONNECTING too, not just OPEN -- otherwise a burst of
    // MutationObserver callbacks before the first socket finishes opening
    // spawns extra sockets that each join the room as a "ghost" member.
    if (socket && (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN)) {
      return;
    }

    trackedVideo = video;
    attachVideoListeners(video);
    updateStatus({ hasVideo: true, roomId: settings.roomId });

    const url = `${settings.serverUrl.replace(/\/$/, "")}/ws/${settings.roomId}`;
    socket = new WebSocket(url);

    socket.addEventListener("open", () => {
      log("connected to sync room", settings.roomId);
      updateStatus({ connected: true });
      pingIntervalHandle = setInterval(sendPing, PING_INTERVAL_MS);
      sendPing();
      heartbeatIntervalHandle = setInterval(() => sendHeartbeat(video), HEARTBEAT_INTERVAL_MS);
    });

    socket.addEventListener("message", (rawMessage) => {
      const message = JSON.parse(rawMessage.data);
      switch (message.type) {
        case "room_state":
          clientId = message.client_id;
          updateStatus({ memberCount: message.member_count });
          break;
        case "member_joined":
        case "member_left":
          updateStatus({ memberCount: message.member_count });
          break;
        case "sync":
          if (message.origin_client_id !== clientId) applyRemoteSync(message);
          break;
        case "pong": {
          const roundTripMs = Date.now() - message.client_sent_at_ms;
          latencyOffsetMs = Date.now() - message.client_sent_at_ms - (message.server_sent_at_ms - message.client_sent_at_ms);
          updateStatus({ latencyMs: roundTripMs });
          break;
        }
        default:
          break;
      }
    });

    socket.addEventListener("close", scheduleReconnect);
    socket.addEventListener("error", () => socket.close());
  }

  function sendPing() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "ping", client_sent_at_ms: Date.now() }));
  }

  function scheduleReconnect() {
    clearInterval(pingIntervalHandle);
    clearInterval(heartbeatIntervalHandle);
    socket = null;
    updateStatus({ connected: false, memberCount: 0, latencyMs: null });
    if (!settings.enabled) return;
    clearTimeout(reconnectTimeoutHandle);
    reconnectTimeoutHandle = setTimeout(connect, RECONNECT_DELAY_MS);
  }

  function disconnect() {
    settings.enabled = false;
    clearInterval(pingIntervalHandle);
    clearInterval(heartbeatIntervalHandle);
    clearTimeout(reconnectTimeoutHandle);
    clearTimeout(mutationDebounceHandle);
    if (socket) socket.close();
    socket = null;
    trackedVideo = null;
    updateStatus({ connected: false, hasVideo: false, memberCount: 0, latencyMs: null, roomId: "" });
  }

  const observer = new MutationObserver(() => {
    if (!settings.enabled || (socket && socket.readyState !== WebSocket.CLOSED)) return;
    // Video players re-render very frequently (progress bar, subtitles,
    // overlays); debounce so a burst of mutations triggers at most one
    // connection attempt instead of one per mutation.
    clearTimeout(mutationDebounceHandle);
    mutationDebounceHandle = setTimeout(connect, MUTATION_DEBOUNCE_MS);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "get_status") {
      sendResponse(status);
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes) => {
    const relevant = ["serverUrl", "roomId", "enabled"].some((key) => key in changes);
    if (!relevant) return;
    loadSettings().then(() => {
      if (settings.enabled) {
        connect();
      } else {
        disconnect();
      }
    });
  });

  loadSettings().then(() => {
    if (settings.enabled) connect();
  });
})();
