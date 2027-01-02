(() => {
  const PING_INTERVAL_MS = 5000;
  const HEARTBEAT_INTERVAL_MS = 4000;
  const SEEK_ECHO_THRESHOLD_SECONDS = 0.75;
  const DRIFT_CORRECTION_THRESHOLD_SECONDS = 1.0;
  const HASH_CHUNK_BYTES = 2 * 1024 * 1024;
  const CONTROLS_HIDE_DELAY_MS = 2500;

  const landingView = document.getElementById("landing-view");
  const roomView = document.getElementById("room-view");
  const landingHeroVideo = document.getElementById("landing-hero-video");
  const heroToggle = document.getElementById("hero-toggle");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const createRoomButton = document.getElementById("create-room-button");
  const createRoomLabel = createRoomButton.querySelector("[data-i18n]");
  const createError = document.getElementById("create-error");
  const joinForm = document.getElementById("join-form");
  const joinRoomInput = document.getElementById("join-room-input");
  const joinRoomButton = document.getElementById("join-room-button");
  const joinError = document.getElementById("join-error");
  const brandHome = document.getElementById("brand-home");
  const roomCodeLabel = document.getElementById("room-code-label");
  const copyInviteButton = document.getElementById("copy-invite-button");
  const copyCodeButton = document.getElementById("copy-code-button");
  const copyFeedback = document.getElementById("copy-feedback");
  const inviteLinkInput = document.getElementById("invite-link");
  const connectionLabel = document.getElementById("connection-label");
  const fileInput = document.getElementById("file-input");
  const dropzone = document.getElementById("dropzone");
  const chooseFileButton = document.getElementById("choose-file");
  const changeFileButton = document.getElementById("change-file");
  const participants = document.getElementById("participants");
  const hashProgressWrap = document.getElementById("hash-progress-wrap");
  const hashProgress = document.getElementById("hash-progress");
  const hashProgressBar = document.getElementById("hash-progress-bar");
  const hashProgressFill = document.getElementById("hash-progress-fill");
  const matchBanner = document.getElementById("match-banner");
  const fingerprintGrid = document.getElementById("fingerprint-grid");
  const fileDetails = document.getElementById("file-details");
  const stageEmpty = document.getElementById("stage-empty");
  const playerShell = document.getElementById("player-shell");
  const video = document.getElementById("movie-player");
  const altAudio = document.getElementById("alt-audio");
  const subtitleOverlay = document.getElementById("subtitle-overlay");
  const audioTrackButton = document.getElementById("audio-track-button");
  const subtitleTrackButton = document.getElementById("subtitle-track-button");
  const audioTrackList = document.getElementById("audio-track-list");
  const subtitleTrackList = document.getElementById("subtitle-track-list");
  const playerLock = document.getElementById("player-lock");
  const playerLockCopy = document.getElementById("player-lock-copy");
  const playerError = document.getElementById("player-error");
  const playerControls = document.getElementById("player-controls");
  const playButton = document.getElementById("play-button");
  const seekBar = document.getElementById("seek-bar");
  const volumeBar = document.getElementById("volume-bar");
  const fullscreenButton = document.getElementById("fullscreen-button");
  const currentTimeLabel = document.getElementById("current-time-label");
  const durationLabel = document.getElementById("duration-label");
  const topbarMeta = document.getElementById("topbar-meta");
  const memberPill = document.getElementById("member-pill");
  const latencyPill = document.getElementById("latency-pill");
  const langSwitch = document.getElementById("lang-switch");
  const leaveRoomButton = document.querySelector(".leave-room-button");
  const LANGUAGE_STORAGE_KEY = "watch-together-lang";
  const I18N = window.WATCH_TOGETHER_I18N;

  const state = {
    language: "uk",
    roomId: "",
    clientId: "",
    memberCount: 0,
    latencyMs: null,
    files: {},
    match: { is_match: false, is_waiting_for_peer: true, mismatched_fields: [] },
    localFingerprint: null,
    objectUrl: "",
    ignoreNextLocalEvent: false,
    latencyOffsetMs: 0,
    connectionStatus: "connecting",
    hashStatus: "idle",
    hashPercent: 0,
    hashError: "",
    isDemoPaused: reducedMotion.matches,
    localFile: null,
    audioTracks: [],
    subtitleTracks: [],
    selectedAudioId: null,
    selectedSubtitleId: null,
    defaultAudioId: null,
    usingAlternateAudio: false,
    trackStatus: "",
  };

  let socket = null;
  let pingIntervalHandle = null;
  let heartbeatIntervalHandle = null;
  let reconnectTimeoutHandle = null;
  let socketGeneration = 0;
  let inviteCopiedTimeoutHandle = null;
  let fileLoadGeneration = 0;
  let hashWorker = null;
  let controlsHideTimeoutHandle = null;
  let alternateAudioUrl = "";
  const extractedAudioCache = new Map();

  const MISMATCH_LABEL_KEYS = {
    name: "mismatchName",
    size_bytes: "mismatchSize",
    mime_type: "mismatchType",
    sha256: "mismatchHash",
    duration_seconds: "mismatchDuration",
    resolution: "mismatchResolution",
  };

  function readStoredLanguage() {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return stored === "en" ? "en" : "uk";
  }

  function t(key, vars) {
    const dictionary = I18N[state.language] || I18N.uk;
    const value = dictionary[key] ?? I18N.uk[key] ?? key;
    if (typeof value !== "string") return value;
    let text = value;
    if (vars) {
      Object.entries(vars).forEach(([name, replacement]) => {
        text = text.replaceAll(`{${name}}`, String(replacement));
      });
    }
    return text;
  }

  function applyStaticTranslations() {
    document.documentElement.lang = state.language;
    document.title = t("pageTitle");
    document.querySelectorAll("[data-i18n]").forEach((element) => {
      element.textContent = t(element.getAttribute("data-i18n"));
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
      element.setAttribute("placeholder", t(element.getAttribute("data-i18n-placeholder")));
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((element) => {
      element.setAttribute("aria-label", t(element.getAttribute("data-i18n-aria")));
    });
    langSwitch.setAttribute("aria-label", t("languageLabel"));
    landingHeroVideo.setAttribute("aria-label", t("heroVideoLabel"));
    updateHeroToggle();
    langSwitch.querySelectorAll("[data-lang]").forEach((button) => {
      const isActive = button.getAttribute("data-lang") === state.language;
      button.classList.toggle("active", isActive);
      button.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
  }

  function refreshDynamicTranslations() {
    applyStaticTranslations();
    resetCopyFeedback();
    renderLatency();
    renderConnectionStatus();
    renderHashProgress();
    if (!playerError.classList.contains("hidden")) {
      playerError.textContent = t("cannotPlayVideo");
    }
    renderFileState();
    renderTrackMenus();
    updatePlayerUi();
    renderFullscreenButton();
  }

  function setLanguage(language) {
    state.language = language === "en" ? "en" : "uk";
    localStorage.setItem(LANGUAGE_STORAGE_KEY, state.language);
    refreshDynamicTranslations();
  }

  function wsUrl(roomId) {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${location.host}/ws/${roomId}`;
  }

  function formatBytes(sizeBytes) {
    const units = t("byteUnits");
    if (sizeBytes < 1024) return `${sizeBytes} ${units[0]}`;
    const largerUnits = units.slice(1);
    let value = sizeBytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < largerUnits.length - 1) {
      value /= 1024;
      unitIndex += 1;
    }
    return `${value.toFixed(value >= 10 ? 1 : 2)} ${largerUnits[unitIndex]}`;
  }

  function formatBitrate(bitrateBps) {
    if (!bitrateBps) return "—";
    if (bitrateBps >= 1_000_000) {
      const megabits = bitrateBps / 1_000_000;
      return t("bitrateMbps", { value: megabits >= 10 ? megabits.toFixed(1) : megabits.toFixed(2) });
    }
    return t("bitrateKbps", { value: Math.max(1, Math.round(bitrateBps / 1000)) });
  }

  function formatCodec(fingerprint) {
    return [fingerprint.video_codec, fingerprint.audio_codec].filter(Boolean).join(" · ") || "—";
  }

  function formatTime(totalSeconds) {
    if (!Number.isFinite(totalSeconds)) return "0:00";
    const seconds = Math.max(0, Math.floor(totalSeconds));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const rest = String(seconds % 60).padStart(2, "0");
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`;
  }

  function setRoomInUrl(roomId) {
    const url = new URL(location.href);
    url.searchParams.set("room", roomId);
    history.replaceState({}, "", url);
  }

  function clearRoomFromUrl() {
    const url = new URL(location.href);
    url.searchParams.delete("room");
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    history.replaceState({}, "", nextUrl || "/");
  }

  function updateHeroToggle() {
    heroToggle.classList.toggle("playing", !landingHeroVideo.paused);
    heroToggle.setAttribute("aria-label", t(landingHeroVideo.paused ? "demoPlay" : "demoPause"));
  }

  function syncLandingHeroPlayback() {
    if (!landingView.classList.contains("hidden") && !state.isDemoPaused) {
      landingHeroVideo.play().catch(() => {});
      return;
    }
    landingHeroVideo.pause();
  }

  async function createRoom() {
    createError.hidden = true;
    createRoomButton.disabled = true;
    createRoomLabel.dataset.i18n = "creatingRoom";
    createRoomLabel.textContent = t("creatingRoom");
    syncJoinButtonState();
    try {
      const response = await fetch("/rooms/new");
      if (!response.ok) throw new Error("Room creation failed");
      const { room_id: roomId } = await response.json();
      if (!isValidRoomId(roomId)) throw new Error("Invalid room code");
      enterRoom(roomId);
    } catch {
      createError.hidden = false;
    } finally {
      createRoomButton.disabled = false;
      createRoomLabel.dataset.i18n = "createRoom";
      createRoomLabel.textContent = t("createRoom");
      syncJoinButtonState();
    }
  }

  function extractRoomId(rawValue) {
    const trimmedValue = String(rawValue || "").trim();
    if (!trimmedValue) return "";
    try {
      const parsedUrl = new URL(trimmedValue, location.origin);
      const roomFromQuery = parsedUrl.searchParams.get("room");
      if (roomFromQuery) return roomFromQuery.trim();
    } catch {
      // Keep the original value when it is not a URL.
    }
    const roomMatch = trimmedValue.match(/[?&]room=([0-9a-fA-F]{8})/i);
    if (roomMatch) return roomMatch[1];
    return trimmedValue;
  }

  function isValidRoomId(roomId) {
    return /^[0-9a-f]{8}$/i.test(roomId);
  }

  function syncJoinButtonState(hasFinishedEditing = false) {
    const roomId = extractRoomId(joinRoomInput.value);
    const isValid = isValidRoomId(roomId);
    const showError = Boolean(roomId) && !isValid && (hasFinishedEditing || !/^[0-9a-f]{1,7}$/i.test(roomId));
    joinRoomButton.disabled = !isValid || createRoomButton.disabled;
    joinRoomInput.setAttribute("aria-invalid", String(showError));
    joinError.hidden = !showError;
  }

  function enterRoom(roomId) {
    state.roomId = extractRoomId(roomId).toLowerCase();
    if (!state.roomId) return;
    createError.hidden = true;
    setRoomInUrl(state.roomId);
    landingView.classList.add("hidden");
    roomView.classList.remove("hidden");
    syncLandingHeroPlayback();
    topbarMeta.hidden = false;
    leaveRoomButton.hidden = false;
    roomCodeLabel.textContent = state.roomId;
    inviteLinkInput.textContent = currentInviteUrl();
    window.scrollTo(0, 0);
    renderFileState();
    connectSocket();
  }

  function connectSocket() {
    const generation = ++socketGeneration;
    if (socket) socket.close();
    socket = new WebSocket(wsUrl(state.roomId));
    state.connectionStatus = "connecting";
    renderConnectionStatus();

    socket.addEventListener("open", () => {
      if (generation !== socketGeneration) return;
      state.connectionStatus = "connected";
      renderConnectionStatus();
      pingIntervalHandle = setInterval(sendPing, PING_INTERVAL_MS);
      sendPing();
      if (state.localFingerprint) sendFingerprint(state.localFingerprint);
    });

    socket.addEventListener("message", (rawMessage) => {
      const message = JSON.parse(rawMessage.data);
      switch (message.type) {
        case "room_state":
          state.clientId = message.client_id;
          updateMemberCount(message.member_count);
          break;
        case "member_joined":
        case "member_left":
          updateMemberCount(message.member_count);
          break;
        case "file_state":
          state.files = message.files || {};
          state.match = message.match;
          renderFileState();
          break;
        case "sync":
          if (message.origin_client_id !== state.clientId) applyRemoteSync(message);
          break;
        case "pong": {
          const roundTripMs = Date.now() - message.client_sent_at_ms;
          state.latencyMs = roundTripMs;
          state.latencyOffsetMs =
            Date.now() - message.client_sent_at_ms - (message.server_sent_at_ms - message.client_sent_at_ms);
          renderLatency();
          break;
        }
        default:
          break;
      }
    });

    socket.addEventListener("close", () => {
      if (generation !== socketGeneration) return;
      state.connectionStatus = "reconnecting";
      renderConnectionStatus();
      clearInterval(pingIntervalHandle);
      reconnectTimeoutHandle = setTimeout(connectSocket, 1500);
    });
  }

  function resetLocalPlayback() {
    fileLoadGeneration += 1;
    if (hashWorker) {
      hashWorker.terminate();
      hashWorker = null;
    }
    video.pause();
    video.removeAttribute("src");
    video.load();
    stopAlternateAudio();
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = "";
    }
    extractedAudioCache.clear();
    fileInput.value = "";
    state.localFile = null;
    state.localFingerprint = null;
    state.hashStatus = "idle";
    state.hashPercent = 0;
    state.hashError = "";
    state.audioTracks = [];
    state.subtitleTracks = [];
    state.selectedAudioId = null;
    state.selectedSubtitleId = null;
    state.defaultAudioId = null;
    state.trackStatus = "";
    playerError.classList.add("hidden");
    subtitleOverlay.classList.add("hidden");
    closeTrackMenus();
  }

  function leaveRoom() {
    if (document.fullscreenElement) {
      document.exitFullscreen();
    }
    socketGeneration += 1;
    clearTimeout(reconnectTimeoutHandle);
    reconnectTimeoutHandle = null;
    clearInterval(pingIntervalHandle);
    pingIntervalHandle = null;
    if (socket) {
      socket.close();
      socket = null;
    }
    resetLocalPlayback();
    state.roomId = "";
    state.clientId = "";
    state.memberCount = 0;
    state.latencyMs = null;
    state.files = {};
    state.match = { is_match: false, is_waiting_for_peer: true, mismatched_fields: [] };
    state.connectionStatus = "connecting";
    landingView.classList.remove("hidden");
    roomView.classList.add("hidden");
    syncLandingHeroPlayback();
    topbarMeta.hidden = true;
    leaveRoomButton.hidden = true;
    joinRoomInput.value = "";
    syncJoinButtonState();
    roomCodeLabel.textContent = "--------";
    inviteLinkInput.textContent = "";
    fingerprintGrid.innerHTML = "";
    fileDetails.classList.add("hidden");
    fileDetails.open = false;
    stageEmpty.classList.remove("hidden");
    playerShell.classList.add("hidden");
    clearRoomFromUrl();
    refreshDynamicTranslations();
    window.scrollTo(0, 0);
  }

  function renderConnectionStatus() {
    connectionLabel.textContent = t(state.connectionStatus);
    connectionLabel.className = `connection-status ${state.connectionStatus}`;
  }

  function sendPing() {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "ping", client_sent_at_ms: Date.now() }));
  }

  function sendFingerprint(fingerprint) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "file", fingerprint }));
  }

  function canPlayTogether() {
    return state.hashStatus === "ready" && state.match.is_match &&
      state.files[state.clientId]?.sha256 === state.localFingerprint?.sha256;
  }

  function sendPlaybackEvent(action) {
    if (!canPlayTogether()) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({
        type: "event",
        action,
        current_time_seconds: video.currentTime,
        playback_rate: video.playbackRate || 1,
      })
    );
  }

  function sendHeartbeat() {
    if (video.paused) return;
    sendPlaybackEvent("heartbeat");
  }

  function updateMemberCount(memberCount) {
    state.memberCount = memberCount;
    renderFileState();
  }

  function classifyLatency(latencyMs) {
    if (latencyMs == null) return "";
    if (latencyMs < 150) return "good";
    if (latencyMs < 400) return "warn";
    return "bad";
  }

  function renderLatency() {
    latencyPill.textContent =
      state.latencyMs == null ? t("latencyEmpty") : t("latency", { ms: state.latencyMs });
    latencyPill.classList.remove("good", "warn", "bad");
    const tone = classifyLatency(state.latencyMs);
    if (tone) latencyPill.classList.add(tone);
  }

  function currentInviteUrl() {
    return `${location.origin}/?room=${encodeURIComponent(state.roomId)}`;
  }

  async function sha256File(file, onProgress) {
    const hasher = new Sha256();
    let offset = 0;
    while (offset < file.size) {
      const chunk = file.slice(offset, offset + HASH_CHUNK_BYTES);
      const buffer = await chunk.arrayBuffer();
      hasher.update(new Uint8Array(buffer));
      offset += chunk.size;
      onProgress(Math.min(1, offset / file.size));
    }
    return hasher.digestHex();
  }

  function sha256FileInWorker(file, onProgress) {
    return new Promise((resolve, reject) => {
      if (hashWorker) hashWorker.terminate();
      try {
        hashWorker = new Worker("/static/hash_worker.js?v=meta1");
      } catch (error) {
        sha256File(file, onProgress).then(resolve, reject);
        return;
      }

      hashWorker.onmessage = (event) => {
        if (event.data?.type === "progress") {
          onProgress(event.data.progress);
          return;
        }
        if (event.data?.type === "done") {
          hashWorker.terminate();
          hashWorker = null;
          resolve(event.data.sha256);
          return;
        }
        hashWorker.terminate();
        hashWorker = null;
        reject(new Error(event.data?.message || t("cannotReadFile")));
      };
      hashWorker.onerror = () => {
        hashWorker.terminate();
        hashWorker = null;
        sha256File(file, onProgress).then(resolve, reject);
      };
      hashWorker.postMessage({ file });
    });
  }

  function readVideoMetadata(file) {
    return new Promise((resolve, reject) => {
      const probe = document.createElement("video");
      const objectUrl = URL.createObjectURL(file);
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        const metadata = {
          duration_seconds: probe.duration,
          video_width: probe.videoWidth,
          video_height: probe.videoHeight,
        };
        URL.revokeObjectURL(objectUrl);
        resolve(metadata);
      };
      probe.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        reject(new Error(t("cannotReadVideo")));
      };
      probe.src = objectUrl;
    });
  }

  function waitForMediaLibrary() {
    if (window.Mediabunny) return Promise.resolve();
    return new Promise((resolve) => {
      window.addEventListener("mediabunny-ready", () => resolve(), { once: true });
    });
  }

  function closeTrackMenus() {
    audioTrackList.classList.add("hidden");
    subtitleTrackList.classList.add("hidden");
  }

  function renderTrackMenus() {
    const tracksApi = window.WatchTogetherTracks;
    audioTrackList.innerHTML = "";
    subtitleTrackList.innerHTML = "";

    if (!state.audioTracks.length) {
      const empty = document.createElement("button");
      empty.type = "button";
      empty.disabled = true;
      empty.textContent = t("noAudioTracks");
      audioTrackList.appendChild(empty);
    } else {
      state.audioTracks.forEach((track, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = tracksApi.trackLabel(track, index, state.language);
        button.classList.toggle("active", track.id === state.selectedAudioId);
        button.addEventListener("click", () => selectAudioTrack(track.id));
        audioTrackList.appendChild(button);
      });
    }

    const offButton = document.createElement("button");
    offButton.type = "button";
    offButton.textContent = t("subtitlesOff");
    offButton.classList.toggle("active", state.selectedSubtitleId == null);
    offButton.addEventListener("click", () => selectSubtitleTrack(null));
    subtitleTrackList.appendChild(offButton);

    if (!state.subtitleTracks.length) {
      const empty = document.createElement("button");
      empty.type = "button";
      empty.disabled = true;
      empty.textContent = t("noSubtitles");
      subtitleTrackList.appendChild(empty);
    } else {
      state.subtitleTracks.forEach((track, index) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = track.isSupported
          ? tracksApi.trackLabel(track, index, state.language)
          : `${tracksApi.trackLabel(track, index, state.language)} · ${t("unsupportedSubtitles")}`;
        button.disabled = !track.isSupported;
        button.classList.toggle("active", track.id === state.selectedSubtitleId);
        button.addEventListener("click", () => selectSubtitleTrack(track.id));
        subtitleTrackList.appendChild(button);
      });
    }
  }

  function renderSubtitleOverlay() {
    const tracksApi = window.WatchTogetherTracks;
    const track = state.subtitleTracks.find((item) => item.id === state.selectedSubtitleId);
    const cue = track ? tracksApi.cueAtTime(track.cues, video.currentTime) : null;
    subtitleOverlay.textContent = cue?.text || "";
    subtitleOverlay.classList.toggle("hidden", !cue);
  }

  function syncAlternateAudio() {
    if (!state.usingAlternateAudio) return;
    altAudio.volume = video.volume;
    altAudio.playbackRate = video.playbackRate || 1;
    if (Math.abs(altAudio.currentTime - video.currentTime) > 0.2) {
      altAudio.currentTime = video.currentTime;
    }
    if (video.paused && !altAudio.paused) altAudio.pause();
    if (!video.paused && altAudio.paused) altAudio.play().catch(() => {});
  }

  function stopAlternateAudio() {
    state.usingAlternateAudio = false;
    altAudio.pause();
    altAudio.removeAttribute("src");
    altAudio.load();
    if (alternateAudioUrl) {
      URL.revokeObjectURL(alternateAudioUrl);
      alternateAudioUrl = "";
    }
    video.muted = false;
  }

  async function selectAudioTrack(trackId) {
    closeTrackMenus();
    if (trackId === state.selectedAudioId) return;
    const nativeTracks = video.audioTracks;
    if (nativeTracks && nativeTracks.length === state.audioTracks.length && nativeTracks.length > 1) {
      for (let index = 0; index < nativeTracks.length; index += 1) {
        nativeTracks[index].enabled = state.audioTracks[index].id === trackId;
      }
      state.selectedAudioId = trackId;
      stopAlternateAudio();
      renderTrackMenus();
      return;
    }

    if (trackId === state.defaultAudioId) {
      state.selectedAudioId = trackId;
      stopAlternateAudio();
      renderTrackMenus();
      return;
    }

    if (!state.localFile) return;
    state.trackStatus = t("preparingAudio");
    playerError.textContent = state.trackStatus;
    playerError.classList.remove("hidden");
    try {
      let blob = extractedAudioCache.get(trackId);
      if (!blob) {
        blob = await window.WatchTogetherTracks.extractAudioTrackBlob(state.localFile, trackId);
        extractedAudioCache.set(trackId, blob);
      }
      stopAlternateAudio();
      alternateAudioUrl = URL.createObjectURL(blob);
      altAudio.src = alternateAudioUrl;
      altAudio.volume = video.volume;
      video.muted = true;
      state.usingAlternateAudio = true;
      state.selectedAudioId = trackId;
      altAudio.currentTime = video.currentTime;
      if (!video.paused) await altAudio.play().catch(() => {});
      playerError.classList.add("hidden");
    } catch (error) {
      state.trackStatus = t("audioTrackFailed");
      playerError.textContent = state.trackStatus;
      playerError.classList.remove("hidden");
    }
    renderTrackMenus();
  }

  function selectSubtitleTrack(trackId) {
    closeTrackMenus();
    state.selectedSubtitleId = trackId;
    renderTrackMenus();
    renderSubtitleOverlay();
  }

  async function loadMediaTracks(file, generation) {
    state.audioTracks = [];
    state.subtitleTracks = [];
    state.selectedAudioId = null;
    state.selectedSubtitleId = null;
    state.defaultAudioId = null;
    extractedAudioCache.clear();
    stopAlternateAudio();
    renderTrackMenus();
    renderSubtitleOverlay();
    try {
      await waitForMediaLibrary();
      const [audioTracks, subtitleTracks] = await Promise.all([
        window.WatchTogetherTracks.listAudioTracks(file),
        window.WatchTogetherTracks.listSubtitleTracks(file),
      ]);
      if (generation !== fileLoadGeneration) return;
      state.audioTracks = audioTracks;
      state.subtitleTracks = subtitleTracks;
      const defaultAudio = audioTracks.find((track) => track.isDefault) || audioTracks[0] || null;
      state.defaultAudioId = defaultAudio?.id ?? null;
      state.selectedAudioId = state.defaultAudioId;
      renderTrackMenus();
    } catch (error) {
      if (generation !== fileLoadGeneration) return;
      renderTrackMenus();
    }
  }

  async function handleSelectedFile(file) {
    if (!file) return;
    const generation = ++fileLoadGeneration;
    state.localFile = file;
    state.hashStatus = "reading";
    state.hashPercent = 0;
    state.hashError = "";
    renderHashProgress();
    playerError.classList.add("hidden");

    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(file);
    video.src = state.objectUrl;
    video.load();
    loadMediaTracks(file, generation);

    state.localFingerprint = {
      name: file.name,
      size_bytes: file.size,
      mime_type: file.type || "application/octet-stream",
      sha256: "",
      duration_seconds: 0,
      video_width: 0,
      video_height: 0,
      last_modified_ms: file.lastModified || 0,
      video_codec: "",
      audio_codec: "",
      bitrate_bps: 0,
    };
    renderFileState();

    try {
      const metadataPromise = readVideoMetadata(file).catch(() => null);
      const mediaInfoPromise = window.WatchTogetherTracks?.readMediaInfo
        ? window.WatchTogetherTracks.readMediaInfo(file).catch(() => null)
        : Promise.resolve(null);
      const hashPromise = sha256FileInWorker(file, (progress) => {
        if (generation !== fileLoadGeneration) return;
        state.hashPercent = Math.round(progress * 100);
        renderHashProgress();
      });
      const [sha256, metadata, mediaInfo] = await Promise.all([
        hashPromise,
        metadataPromise,
        mediaInfoPromise,
      ]);
      if (generation !== fileLoadGeneration) return;

      const durationSeconds = metadata?.duration_seconds || mediaInfo?.duration_seconds || 0;
      const videoWidth = metadata?.video_width || mediaInfo?.video_width || 0;
      const videoHeight = metadata?.video_height || mediaInfo?.video_height || 0;
      if (!durationSeconds && !videoWidth) {
        throw new Error(t("cannotReadVideo"));
      }
      const bitrateBps =
        mediaInfo?.bitrate_bps ||
        (durationSeconds > 0 ? Math.round((file.size * 8) / durationSeconds) : 0);

      state.localFingerprint = {
        ...state.localFingerprint,
        sha256,
        duration_seconds: durationSeconds,
        video_width: videoWidth,
        video_height: videoHeight,
        video_codec: mediaInfo?.video_codec || "",
        audio_codec: mediaInfo?.audio_codec || "",
        bitrate_bps: bitrateBps,
      };
      sendFingerprint(state.localFingerprint);
      state.hashStatus = "ready";
      renderHashProgress();
      renderFileState();
    } catch (error) {
      if (generation !== fileLoadGeneration) return;
      state.hashStatus = "error";
      state.hashError = error.message || t("cannotReadFile");
      renderHashProgress();
      renderFileState();
    }
  }

  function renderHashProgress() {
    if (state.hashStatus === "idle" || state.hashStatus === "ready") {
      hashProgressWrap.hidden = true;
      return;
    }

    const isReading = state.hashStatus === "reading";
    hashProgressWrap.hidden = false;
    hashProgressBar.hidden = !isReading;
    hashProgressBar.setAttribute("aria-label", t("hashProgressLabel"));
    hashProgressBar.setAttribute("aria-valuenow", String(state.hashPercent));
    hashProgressFill.style.width = `${isReading ? state.hashPercent : 0}%`;

    if (isReading) {
      hashProgress.textContent = t("readingFile", { percent: state.hashPercent });
    } else if (state.hashStatus === "error") {
      hashProgress.textContent = state.hashError || t("cannotReadFile");
    }
  }

  function participantRow(name, file, kind) {
    const isWaiting = kind === "waiting";
    const status = isWaiting ? t("inviteHint") : file?.name || t("noFile");
    return `<li class="participant ${kind}">
      <span class="avatar" aria-hidden="true">
        <svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1"/></svg>
      </span>
      <div><strong>${escapeHtml(name)}</strong><span>${escapeHtml(status)}</span></div>
    </li>`;
  }

  function participantName(index) {
    return state.memberCount > 2 ? `${t("friend")} ${index + 1}` : t("friend");
  }

  function renderParticipants(peers) {
    memberPill.textContent = String(state.memberCount);
    const rows = [participantRow(t("you"), state.localFingerprint, "self")];
    if (state.memberCount < 2) {
      rows.push(participantRow(t("waitingFriend"), null, "waiting"));
    } else {
      for (let i = 0; i < state.memberCount - 1; i++) {
        rows.push(participantRow(participantName(i), peers[i], "peer"));
      }
    }
    participants.innerHTML = rows.join("");
  }

  function renderFileState() {
    const peers = Object.entries(state.files)
      .filter(([id]) => id !== state.clientId)
      .map(([, file]) => file);
    renderParticipants(peers);
    const files = peers.map((file, i) => [participantName(i), file]);
    if (state.localFingerprint) files.unshift([t("you"), state.localFingerprint]);
    fileDetails.classList.toggle("hidden", !files.length);
    fingerprintGrid.innerHTML = files
      .map(([title, fingerprint]) => {
        const hashText = fingerprint.sha256 ? escapeHtml(fingerprint.sha256) : "—";
        return `<article class="fingerprint-card">
          <h3>${title}</h3>
          <table class="fingerprint-table">
            <tbody>
              <tr><th>${t("metaName")}</th><td class="file-name">${escapeHtml(fingerprint.name)}</td></tr>
              <tr><th>${t("metaSize")}</th><td>${formatBytes(fingerprint.size_bytes)}</td></tr>
              <tr><th>${t("metaType")}</th><td>${escapeHtml(fingerprint.mime_type)}</td></tr>
              <tr><th>${t("metaDuration")}</th><td>${fingerprint.duration_seconds ? formatTime(fingerprint.duration_seconds) : "—"}</td></tr>
              <tr><th>${t("metaResolution")}</th><td>${fingerprint.video_width ? `${fingerprint.video_width}×${fingerprint.video_height}` : "—"}</td></tr>
              <tr><th>${t("metaCodec")}</th><td>${escapeHtml(formatCodec(fingerprint))}</td></tr>
              <tr><th>${t("metaBitrate")}</th><td>${formatBitrate(fingerprint.bitrate_bps)}</td></tr>
              <tr><th>${t("metaHash")}</th><td class="file-hash">${hashText}</td></tr>
            </tbody>
          </table>
        </article>`;
      })
      .join("");

    const hasLocalFile = Boolean(state.localFingerprint);
    const hasFriend = state.memberCount >= 2;
    const isReady = state.hashStatus === "ready";
    const isMatch = canPlayTogether();
    stageEmpty.classList.toggle("hidden", hasLocalFile);
    changeFileButton.hidden = !hasLocalFile;
    playerShell.classList.toggle("hidden", !hasLocalFile);
    playerShell.classList.toggle("locked", !isMatch);
    playButton.disabled = seekBar.disabled = !isMatch;
    playerLock.classList.toggle("hidden", isMatch || state.hashStatus === "error");

    if (isMatch) {
      matchBanner.className = "match-banner ok";
      matchBanner.textContent = t("filesMatch");
    } else if (isReady && state.match.mismatched_fields?.length) {
      matchBanner.className = "match-banner bad";
      matchBanner.textContent = t("filesMismatch", {
        fields: state.match.mismatched_fields
          .map((field) => t(MISMATCH_LABEL_KEYS[field] || field))
          .join(", "),
      });
      playerLockCopy.textContent = t("lockMismatch");
      video.pause();
    } else {
      matchBanner.className = !hasLocalFile && peers.length ? "match-banner waiting" : "hidden";
      matchBanner.textContent = t("waitingYourFile");
      if (state.hashStatus === "reading") playerLockCopy.textContent = t("lockReading");
      else if (!hasFriend) playerLockCopy.textContent = t("lockWaitingAlone");
      else playerLockCopy.textContent = t("lockWaitingFriend");
    }
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function estimateRemoteTimeNow(message) {
    const elapsedSinceServerMs = Date.now() - message.server_sent_at_ms + state.latencyOffsetMs;
    const isLikelyPlaying = message.action === "play" || message.action === "heartbeat";
    return isLikelyPlaying
      ? message.current_time_seconds + (Math.max(elapsedSinceServerMs, 0) / 1000) * message.playback_rate
      : message.current_time_seconds;
  }

  function applyRemoteSync(message) {
    if (!canPlayTogether() || !video.src) return;

    if (message.action === "heartbeat") {
      if (video.paused) return;
      const expectedTime = estimateRemoteTimeNow(message);
      if (Math.abs(video.currentTime - expectedTime) > DRIFT_CORRECTION_THRESHOLD_SECONDS) {
        state.ignoreNextLocalEvent = true;
        video.currentTime = expectedTime;
      }
      return;
    }

    const compensatedTime = estimateRemoteTimeNow(message);
    state.ignoreNextLocalEvent = true;
    if (Math.abs(video.currentTime - compensatedTime) > SEEK_ECHO_THRESHOLD_SECONDS) {
      video.currentTime = compensatedTime;
    }
    if (video.playbackRate !== message.playback_rate) {
      video.playbackRate = message.playback_rate;
    }
    if (message.action === "play") {
      video.play().catch(() => {});
    } else if (message.action === "pause") {
      video.pause();
    }
  }

  function updatePlayerUi() {
    currentTimeLabel.textContent = formatTime(video.currentTime);
    durationLabel.textContent = formatTime(video.duration);
    if (video.duration) {
      seekBar.value = String(Math.round((video.currentTime / video.duration) * 1000));
    }
    const isPlaying = !video.paused && !video.ended;
    playButton.textContent = isPlaying ? t("pause") : t("play");
    playButton.setAttribute("aria-label", playButton.textContent);
    renderFullscreenButton();
  }

  function renderFullscreenButton() {
    const label = isPlayerFullscreen() ? t("exitFullscreen") : t("fullscreen");
    fullscreenButton.textContent = label;
    fullscreenButton.setAttribute("aria-label", label);
  }

  landingHeroVideo.addEventListener("play", updateHeroToggle);
  landingHeroVideo.addEventListener("pause", updateHeroToggle);
  heroToggle.addEventListener("click", () => {
    state.isDemoPaused = !landingHeroVideo.paused;
    syncLandingHeroPlayback();
  });
  reducedMotion.addEventListener("change", () => {
    state.isDemoPaused = reducedMotion.matches;
    syncLandingHeroPlayback();
  });

  createRoomButton.addEventListener("click", createRoom);

  joinRoomInput.addEventListener("input", () => {
    const extractedRoomId = extractRoomId(joinRoomInput.value);
    if (extractedRoomId && extractedRoomId !== joinRoomInput.value.trim() && isValidRoomId(extractedRoomId)) {
      joinRoomInput.value = extractedRoomId;
    }
    syncJoinButtonState();
  });

  joinRoomInput.addEventListener("blur", () => {
    joinRoomInput.value = joinRoomInput.value.trim();
    syncJoinButtonState(true);
  });

  joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const roomId = extractRoomId(joinRoomInput.value);
    if (createRoomButton.disabled || !isValidRoomId(roomId)) {
      syncJoinButtonState(true);
      return;
    }
    enterRoom(roomId);
  });

  brandHome.addEventListener("click", (event) => {
    event.preventDefault();
    if (state.roomId) {
      leaveRoom();
      return;
    }
    createError.hidden = true;
    joinRoomInput.value = "";
    syncJoinButtonState();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  function resetCopyFeedback() {
    clearTimeout(inviteCopiedTimeoutHandle);
    copyFeedback.hidden = true;
    inviteLinkInput.hidden = true;
    copyCodeButton.classList.remove("copied");
    copyInviteButton.classList.remove("copied");
    copyInviteButton.querySelector("span").textContent = t("copyInvite");
  }

  async function copyRoomInfo(button, source) {
    resetCopyFeedback();
    const roomId = state.roomId;
    try {
      await navigator.clipboard.writeText(source.textContent);
    } catch {
      if (roomId !== state.roomId) return;
      source.hidden = false;
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(source);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand("copy")) {
        copyFeedback.textContent = t("copyManually");
        copyFeedback.hidden = false;
        return;
      }
      selection.removeAllRanges();
      inviteLinkInput.hidden = true;
    }
    if (roomId !== state.roomId) return;
    button.classList.add("copied");
    if (button === copyInviteButton) button.querySelector("span").textContent = t("copied");
    inviteCopiedTimeoutHandle = setTimeout(resetCopyFeedback, 1800);
  }

  copyInviteButton.addEventListener("click", () => copyRoomInfo(copyInviteButton, inviteLinkInput));
  copyCodeButton.addEventListener("click", () => copyRoomInfo(copyCodeButton, roomCodeLabel));

  langSwitch.addEventListener("click", (event) => {
    const button = event.target.closest("[data-lang]");
    if (!button) return;
    setLanguage(button.getAttribute("data-lang"));
  });

  leaveRoomButton.addEventListener("click", leaveRoom);
  chooseFileButton.addEventListener("click", () => fileInput.click());
  changeFileButton.addEventListener("click", () => fileInput.click());

  fileInput.addEventListener("change", () => {
    handleSelectedFile(fileInput.files?.[0]);
  });

  ["dragenter", "dragover"].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.remove("dragover");
    });
  });
  dropzone.addEventListener("drop", (event) => {
    handleSelectedFile(event.dataTransfer?.files?.[0]);
  });

  playButton.addEventListener("click", async () => {
    if (!canPlayTogether()) return;
    if (video.paused || video.ended) {
      try {
        await video.play();
      } catch (error) {
        updatePlayerUi();
        return;
      }
    } else {
      video.pause();
    }
    updatePlayerUi();
  });

  video.addEventListener("click", () => {
    playButton.click();
  });

  seekBar.addEventListener("input", () => {
    if (!canPlayTogether() || !video.duration) return;
    video.currentTime = (Number(seekBar.value) / 1000) * video.duration;
  });

  volumeBar.addEventListener("input", () => {
    video.volume = Number(volumeBar.value);
    altAudio.volume = video.volume;
  });

  audioTrackButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const shouldOpen = audioTrackList.classList.contains("hidden");
    closeTrackMenus();
    audioTrackList.classList.toggle("hidden", !shouldOpen);
    showPlayerControls();
  });

  subtitleTrackButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const shouldOpen = subtitleTrackList.classList.contains("hidden");
    closeTrackMenus();
    subtitleTrackList.classList.toggle("hidden", !shouldOpen);
    showPlayerControls();
  });

  document.addEventListener("click", () => {
    closeTrackMenus();
  });

  function isPlayerFullscreen() {
    return document.fullscreenElement === playerShell;
  }

  function showPlayerControls() {
    playerShell.classList.remove("controls-hidden");
  }

  function scheduleHidePlayerControls() {
    clearTimeout(controlsHideTimeoutHandle);
    if (!isPlayerFullscreen()) {
      showPlayerControls();
      return;
    }
    if (!audioTrackList.classList.contains("hidden") || !subtitleTrackList.classList.contains("hidden")) {
      showPlayerControls();
      return;
    }
    controlsHideTimeoutHandle = setTimeout(() => {
      if (isPlayerFullscreen()) playerShell.classList.add("controls-hidden");
    }, CONTROLS_HIDE_DELAY_MS);
  }

  fullscreenButton.addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else playerShell.requestFullscreen();
  });

  document.addEventListener("fullscreenchange", () => {
    renderFullscreenButton();
    showPlayerControls();
    scheduleHidePlayerControls();
  });

  playerShell.addEventListener("mousemove", () => {
    showPlayerControls();
    scheduleHidePlayerControls();
  });

  playerControls.addEventListener("mouseenter", () => {
    showPlayerControls();
    clearTimeout(controlsHideTimeoutHandle);
  });

  playerControls.addEventListener("mouseleave", () => {
    scheduleHidePlayerControls();
  });

  video.addEventListener("play", () => {
    if (state.ignoreNextLocalEvent) {
      state.ignoreNextLocalEvent = false;
      updatePlayerUi();
      return;
    }
    sendPlaybackEvent("play");
    updatePlayerUi();
  });
  video.addEventListener("pause", () => {
    if (state.ignoreNextLocalEvent) {
      state.ignoreNextLocalEvent = false;
      updatePlayerUi();
      return;
    }
    sendPlaybackEvent("pause");
    updatePlayerUi();
  });
  video.addEventListener("seeked", () => {
    if (state.ignoreNextLocalEvent) {
      state.ignoreNextLocalEvent = false;
      updatePlayerUi();
      return;
    }
    sendPlaybackEvent("seek");
    updatePlayerUi();
  });
  video.addEventListener("playing", updatePlayerUi);
  video.addEventListener("ended", updatePlayerUi);
  video.addEventListener("timeupdate", () => {
    updatePlayerUi();
    syncAlternateAudio();
    renderSubtitleOverlay();
  });
  video.addEventListener("seeked", syncAlternateAudio);
  video.addEventListener("play", syncAlternateAudio);
  video.addEventListener("pause", syncAlternateAudio);
  video.addEventListener("ratechange", syncAlternateAudio);
  video.addEventListener("loadedmetadata", updatePlayerUi);
  video.addEventListener("loadeddata", () => {
    playerError.classList.add("hidden");
  });
  video.addEventListener("error", () => {
    if (!video.src) return;
    playerError.textContent = t("cannotPlayVideo");
    playerError.classList.remove("hidden");
  });

  document.addEventListener("keydown", (event) => {
    if (!canPlayTogether() || event.target.closest("input, button, summary")) return;
    if (event.code === "Space") {
      event.preventDefault();
      playButton.click();
    } else if (event.code === "ArrowRight") {
      video.currentTime = Math.min(video.duration || 0, video.currentTime + 5);
    } else if (event.code === "ArrowLeft") {
      video.currentTime = Math.max(0, video.currentTime - 5);
    } else if (event.key === "f") {
      fullscreenButton.click();
    }
  });

  heartbeatIntervalHandle = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

  state.language = readStoredLanguage();
  refreshDynamicTranslations();
  syncJoinButtonState();

  const initialRoomId = new URLSearchParams(location.search).get("room");
  if (initialRoomId) enterRoom(initialRoomId);
  else syncLandingHeroPlayback();

  class Sha256 {
    constructor() {
      this._buffer = new Uint8Array(0);
      this._bytesHashed = 0;
      this._hash = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
      ]);
    }

    update(chunk) {
      const merged = new Uint8Array(this._buffer.length + chunk.length);
      merged.set(this._buffer);
      merged.set(chunk, this._buffer.length);
      const completeLength = merged.length - (merged.length % 64);
      for (let offset = 0; offset < completeLength; offset += 64) {
        this._compress(merged.subarray(offset, offset + 64));
      }
      this._buffer = merged.subarray(completeLength);
      this._bytesHashed += chunk.length;
    }

    digestHex() {
      const bitLength = this._bytesHashed * 8;
      const paddingLength = this._buffer.length < 56 ? 56 - this._buffer.length : 120 - this._buffer.length;
      const tail = new Uint8Array(this._buffer.length + paddingLength + 8);
      tail.set(this._buffer);
      tail[this._buffer.length] = 0x80;
      const view = new DataView(tail.buffer);
      view.setUint32(tail.length - 4, bitLength, false);
      for (let offset = 0; offset < tail.length; offset += 64) {
        this._compress(tail.subarray(offset, offset + 64));
      }
      return Array.from(this._hash)
        .map((word) => word.toString(16).padStart(8, "0"))
        .join("");
    }

    _compress(chunk) {
      const words = new Uint32Array(64);
      const view = new DataView(chunk.buffer, chunk.byteOffset, 64);
      for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(index * 4, false);
      for (let index = 16; index < 64; index += 1) {
        const s0 = rotateRight(words[index - 15], 7) ^ rotateRight(words[index - 15], 18) ^ (words[index - 15] >>> 3);
        const s1 = rotateRight(words[index - 2], 17) ^ rotateRight(words[index - 2], 19) ^ (words[index - 2] >>> 10);
        words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0;
      }

      let [a, b, c, d, e, f, g, h] = this._hash;
      for (let index = 0; index < 64; index += 1) {
        const S1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + K[index] + words[index]) >>> 0;
        const S0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + temp1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) >>> 0;
      }

      this._hash[0] = (this._hash[0] + a) >>> 0;
      this._hash[1] = (this._hash[1] + b) >>> 0;
      this._hash[2] = (this._hash[2] + c) >>> 0;
      this._hash[3] = (this._hash[3] + d) >>> 0;
      this._hash[4] = (this._hash[4] + e) >>> 0;
      this._hash[5] = (this._hash[5] + f) >>> 0;
      this._hash[6] = (this._hash[6] + g) >>> 0;
      this._hash[7] = (this._hash[7] + h) >>> 0;
    }
  }

  function rotateRight(value, bits) {
    return (value >>> bits) | (value << (32 - bits));
  }

  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
})();
