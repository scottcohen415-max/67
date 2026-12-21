// In-memory room state per Cloudflare edge isolate + Cache API fallback for cross-edge sync
const memoryRooms = new Map();

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type"
        }
      });
    }

    // Route 1: Party Room API (Create / Join / Trigger Sound / Poll Sync)
    if (url.pathname === "/api/party") {
      const action = url.searchParams.get("action") || "poll";
      const room = (url.searchParams.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);

      if (!room) {
        return jsonResponse({ error: "Missing room code" }, 400);
      }

      const roomKeyUrl = new URL(`https://party-sync.scotty.website/room/${room}`);
      const cache = caches.default;

      let state = memoryRooms.get(room);
      if (!state) {
        const cached = await cache.match(roomKeyUrl);
        if (cached) {
          try {
            state = await cached.json();
          } catch (e) {}
        }
      }

      if (!state) {
        state = {
          room,
          eventId: 0,
          type: "none",
          sound: null,
          sender: "",
          updatedAt: Date.now()
        };
      }

      if (action === "play" && request.method === "POST") {
        let body = {};
        try {
          body = await request.json();
        } catch (e) {}

        state = {
          room,
          eventId: (state.eventId || 0) + 1,
          type: "play",
          sound: body.sound || null,
          sender: (body.sender || "Guest").slice(0, 20),
          updatedAt: Date.now()
        };

        memoryRooms.set(room, state);
        const cacheResp = new Response(JSON.stringify(state), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=300"
          }
        });
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(cache.put(roomKeyUrl, cacheResp));
        } else {
          await cache.put(roomKeyUrl, cacheResp);
        }

        return jsonResponse(state);
      }

      if (action === "stop" && request.method === "POST") {
        state = {
          room,
          eventId: (state.eventId || 0) + 1,
          type: "stop",
          sound: null,
          sender: "",
          updatedAt: Date.now()
        };

        memoryRooms.set(room, state);
        const cacheResp = new Response(JSON.stringify(state), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "public, max-age=300"
          }
        });
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(cache.put(roomKeyUrl, cacheResp));
        } else {
          await cache.put(roomKeyUrl, cacheResp);
        }

        return jsonResponse(state);
      }

      return jsonResponse(state);
    }

    // Route 2: Sounds API (50 per page, parallel-ready)
    if (url.pathname === "/api/sounds") {
      const mode = url.searchParams.get("mode") || "random";
      const q = (url.searchParams.get("q") || "").trim();
      const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10));
      const pageSize = 50;

      if (env && env.FREESOUND_API_KEY) {
        try {
          const queryTerm = mode === "search" && q ? q : "sound effect";
          const sortParam = mode === "random" ? "&sort=rating_desc" : "";
          const apiUrl = `https://freesound.org/apiv2/search/text/?query=${encodeURIComponent(queryTerm)}&page=${page}&page_size=${pageSize}&fields=id,name,previews${sortParam}&token=${encodeURIComponent(env.FREESOUND_API_KEY)}`;

          const res = await fetch(apiUrl);
          if (res.ok) {
            const data = await res.json();
            const sounds = (data.results || [])
              .filter(item => item.previews && item.previews["preview-hq-mp3"])
              .map(item => ({
                title: item.name.replace(/\.[a-zA-Z0-9]+$/, ""),
                url: item.previews["preview-hq-mp3"],
                source: "freesound"
              }));

            return jsonResponse({ sounds });
          }
        } catch (err) {}
      }

      const builtInSounds = generatePresetList();
      let filtered = builtInSounds;

      if (mode === "search" && q) {
        const lower = q.toLowerCase();
        filtered = builtInSounds.filter(s => s.title.toLowerCase().includes(lower));
      } else if (mode === "random") {
        filtered = [...builtInSounds].sort(() => Math.random() - 0.5);
      }

      const start = (page - 1) * pageSize;
      const slice = filtered.slice(start, start + pageSize);

      return jsonResponse({ sounds: slice });
    }

    // Route 3: Serve white/black scotty.website UI with Party Join
    return new Response(HTML_PAGE, {
      headers: {
        "Content-Type": "text/html; charset=UTF-8",
        "Cache-Control": "no-cache"
      }
    });
  }
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store"
    }
  });
}

function generatePresetList() {
  const presets = [
    ["Airhorn Blast", "airhorn"],
    ["Vine Boom", "boom"],
    ["Bruh Bass Drop", "bassdrop"],
    ["Success Chime", "chime"],
    ["Error Buzzer", "buzzer"],
    ["Retro Coin", "coin"],
    ["Laser Pew", "laser"],
    ["8-Bit Jump", "jump"],
    ["Power Up", "powerup"],
    ["Sad Trombone", "trombone"],
    ["Sci-Fi Alarm", "alarm"],
    ["Victory Fanfare", "fanfare"],
    ["Pop Click", "pop"],
    ["Subwoofer Hit", "subhit"],
    ["Notification Ding", "ding"],
    ["Glitch Zap", "zap"],
    ["Arcade Explosion", "explosion"],
    ["UFO Warp", "ufo"],
    ["Level Complete", "levelup"],
    ["Game Over", "gameover"],
    ["Radar Ping", "ping"],
    ["Synth Chord Major", "chord_maj"],
    ["Synth Chord Minor", "chord_min"],
    ["Cyber Siren", "siren"],
    ["Doorbell", "doorbell"],
    ["Whistle Up", "whistle_up"],
    ["Whistle Down", "whistle_down"],
    ["Kick Drum", "kick"],
    ["Snare Hit", "snare"],
    ["Hi-Hat Crisp", "hihat"],
    ["Clap Snap", "clap"],
    ["808 Cowbell", "cowbell"],
    ["Laser Cannon", "cannon"],
    ["Teleport", "teleport"],
    ["Shield Recharge", "shield"],
    ["Critical Hit", "crit"],
    ["Menu Select", "select"],
    ["Menu Back", "back"],
    ["Countdown Beep", "beep"],
    ["Countdown Go", "go"],
    ["Mystery Box", "mystery"],
    ["Sparkle", "sparkle"],
    ["Low Rumble", "rumble"],
    ["High Ping", "highping"],
    ["Spring Boing", "boing"],
    ["Digital Blip", "blip"],
    ["Alert Tone", "alert"],
    ["Tada Chord", "tada"],
    ["Deep Horn", "deephorn"],
    ["Turbo Boost", "turbo"],
    ["Checkpoint", "checkpoint"],
    ["Combo x2", "combo2"],
    ["Combo x5", "combo5"],
    ["Warp Speed", "warpspeed"],
    ["System Boot", "boot"],
    ["System Shutdown", "shutdown"],
    ["Coin Rain", "coinrain"],
    ["Boss Warning", "bosswarn"],
    ["Secret Unlocked", "secret"],
    ["Final Lap", "finallap"]
  ];

  return presets.map(([title, preset]) => ({
    title,
    preset,
    source: "synth"
  }));
}

const HTML_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>scotty.website</title>
  <style>
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }

    body {
      background-color: #ffffff;
      color: #000000;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 36px 20px 60px;
    }

    h1 {
      font-size: 28px;
      font-weight: 800;
      margin-bottom: 18px;
      letter-spacing: -0.5px;
      color: #000000;
    }

    .party-bar {
      width: 100%;
      max-width: 720px;
      border: 2px solid #000000;
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 18px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background-color: #ffffff;
    }

    .party-left {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .party-badge {
      font-size: 12px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      padding: 4px 8px;
      border: 2px solid #000000;
      border-radius: 6px;
      background-color: #ffffff;
      color: #000000;
    }

    .party-badge.active {
      background-color: #000000;
      color: #ffffff;
    }

    .party-controls {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }

    .room-input {
      width: 125px;
      border: 2px solid #000000;
      border-radius: 8px;
      padding: 8px 10px;
      font-size: 13px;
      font-weight: 700;
      text-transform: uppercase;
      color: #000000;
      background-color: #ffffff;
      outline: none;
    }

    .btn-sm {
      border: 2px solid #000000;
      border-radius: 8px;
      padding: 8px 12px;
      font-size: 12.5px;
      font-weight: 700;
      cursor: pointer;
      background-color: #ffffff;
      color: #000000;
    }

    .btn-sm.primary {
      background-color: #000000;
      color: #ffffff;
    }

    .btn-sm:hover {
      background-color: #000000;
      color: #ffffff;
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      justify-content: center;
      width: 100%;
      max-width: 720px;
      margin-bottom: 24px;
    }

    input[type="text"].search-box {
      flex: 1;
      min-width: 240px;
      background-color: #ffffff;
      border: 2px solid #000000;
      border-radius: 8px;
      padding: 12px 16px;
      color: #000000;
      font-size: 15px;
      outline: none;
    }

    input[type="text"]::placeholder {
      color: #666666;
    }

    button {
      border: 2px solid #000000;
      border-radius: 8px;
      padding: 12px 18px;
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
      transition: background-color 0.12s ease, color 0.12s ease, transform 0.08s ease;
    }

    button:active {
      transform: scale(0.97);
    }

    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .btn-search {
      background-color: #000000;
      color: #ffffff;
    }

    .btn-search:hover {
      background-color: #222222;
    }

    .btn-random,
    .btn-stop,
    .btn-load-more {
      background-color: #ffffff;
      color: #000000;
    }

    .btn-random:hover,
    .btn-stop:hover,
    .btn-load-more:hover {
      background-color: #000000;
      color: #ffffff;
    }

    .status {
      width: 100%;
      max-width: 1100px;
      font-size: 13px;
      font-weight: 700;
      color: #000000;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 16px;
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }

    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
      gap: 12px;
      width: 100%;
      max-width: 1100px;
    }

    .sound-btn {
      background-color: #ffffff;
      border: 2px solid #000000;
      color: #000000;
      padding: 14px;
      border-radius: 10px;
      text-align: left;
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 54px;
      word-break: break-word;
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.3;
    }

    .sound-btn:hover {
      background-color: #f3f3f3;
    }

    .sound-btn.playing {
      background-color: #000000;
      color: #ffffff;
    }

    .dot {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background-color: #000000;
      flex-shrink: 0;
    }

    .sound-btn.playing .dot {
      background-color: #ffffff;
    }

    .load-more-wrap {
      margin-top: 28px;
      display: flex;
      justify-content: center;
    }

    .btn-load-more {
      padding: 12px 26px;
    }
  </style>
</head>
<body>
  <h1>scotty.website</h1>

  <!-- Party Join Bar -->
  <div class="party-bar">
    <div class="party-left">
      <span id="partyBadge" class="party-badge">SOLO MODE</span>
      <span id="partyInfo" style="font-size: 13px; font-weight: 600;">Create or join a party to sync sounds</span>
    </div>
    <div class="party-controls">
      <input id="roomCodeInput" class="room-input" type="text" maxlength="8" placeholder="ROOM CODE" />
      <button id="joinPartyBtn" class="btn-sm primary" type="button">Join Party</button>
      <button id="createPartyBtn" class="btn-sm" type="button">Create Party</button>
      <button id="copyLinkBtn" class="btn-sm" type="button" style="display: none;">Copy Link</button>
      <button id="leavePartyBtn" class="btn-sm" type="button" style="display: none;">Leave</button>
    </div>
  </div>

  <!-- Search & Action Controls -->
  <div class="controls">
    <input id="searchInput" class="search-box" type="text" placeholder="Search all sounds..." />
    <button id="searchBtn" class="btn-search" type="button">Search</button>
    <button id="randomBtn" class="btn-random" type="button">Random</button>
    <button id="stopBtn" class="btn-stop" type="button">Stop All</button>
  </div>

  <div class="status">
    <span id="statusText">LOADING SOUNDS...</span>
    <span id="partyActivityText"></span>
  </div>

  <div id="soundGrid" class="grid"></div>

  <div class="load-more-wrap">
    <button id="loadMoreBtn" class="btn-load-more" type="button" style="display: none;">Load more</button>
  </div>

  <script>
    let currentMode = "random";
    let currentQuery = "";
    let nextPage = 1;
    let isLoading = false;
    let totalShown = 0;

    // Party state
    let activeRoom = "";
    let lastEventId = 0;
    let pollTimer = null;

    const activeAudios = new Set();
    const activeNodes = new Set();
    let audioCtx = null;

    const partyBadge = document.getElementById("partyBadge");
    const partyInfo = document.getElementById("partyInfo");
    const roomCodeInput = document.getElementById("roomCodeInput");
    const joinPartyBtn = document.getElementById("joinPartyBtn");
    const createPartyBtn = document.getElementById("createPartyBtn");
    const copyLinkBtn = document.getElementById("copyLinkBtn");
    const leavePartyBtn = document.getElementById("leavePartyBtn");
    const partyActivityText = document.getElementById("partyActivityText");

    const searchInput = document.getElementById("searchInput");
    const searchBtn = document.getElementById("searchBtn");
    const randomBtn = document.getElementById("randomBtn");
    const stopBtn = document.getElementById("stopBtn");
    const statusText = document.getElementById("statusText");
    const soundGrid = document.getElementById("soundGrid");
    const loadMoreBtn = document.getElementById("loadMoreBtn");

    function getAudioContext() {
      if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        audioCtx = new Ctx();
      }
      if (audioCtx.state === "suspended") {
        audioCtx.resume();
      }
      return audioCtx;
    }

    function stopAllSounds(broadcast = true) {
      activeAudios.forEach((audio) => {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch (e) {}
      });
      activeAudios.clear();

      activeNodes.forEach((node) => {
        try {
          node.stop();
        } catch (e) {}
      });
      activeNodes.clear();

      document.querySelectorAll(".sound-btn.playing").forEach((el) => {
        el.classList.remove("playing");
      });

      if (broadcast && activeRoom) {
        fetch(\`/api/party?action=stop&room=\${encodeURIComponent(activeRoom)}\`, {
          method: "POST"
        })
          .then(r => r.json())
          .then(data => {
            if (data.eventId) lastEventId = Math.max(lastEventId, data.eventId);
          })
          .catch(() => {});
      }
    }

    function playSynthPreset(preset, btnEl) {
      const ctx = getAudioContext();
      const now = ctx.currentTime;
      if (btnEl) btnEl.classList.add("playing");

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);

      let duration = 0.45;

      switch (preset) {
        case "airhorn":
        case "deephorn":
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(preset === "deephorn" ? 180 : 440, now);
          osc.frequency.exponentialRampToValueAtTime(preset === "deephorn" ? 165 : 415, now + 0.65);
          gain.gain.setValueAtTime(0.35, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.65);
          duration = 0.65;
          break;
        case "boom":
        case "bassdrop":
        case "subhit":
        case "kick":
          osc.type = "sine";
          osc.frequency.setValueAtTime(150, now);
          osc.frequency.exponentialRampToValueAtTime(32, now + 0.55);
          gain.gain.setValueAtTime(0.6, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
          duration = 0.55;
          break;
        case "coin":
        case "coinrain":
          osc.type = "square";
          osc.frequency.setValueAtTime(987.77, now);
          osc.frequency.setValueAtTime(1318.51, now + 0.08);
          gain.gain.setValueAtTime(0.2, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
          duration = 0.35;
          break;
        case "laser":
        case "cannon":
        case "zap":
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(950, now);
          osc.frequency.exponentialRampToValueAtTime(110, now + 0.28);
          gain.gain.setValueAtTime(0.25, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
          duration = 0.28;
          break;
        case "trombone":
        case "gameover":
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(311, now);
          osc.frequency.setValueAtTime(293, now + 0.22);
          osc.frequency.setValueAtTime(277, now + 0.44);
          osc.frequency.linearRampToValueAtTime(220, now + 0.85);
          gain.gain.setValueAtTime(0.25, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
          duration = 0.85;
          break;
        case "buzzer":
        case "bosswarn":
          osc.type = "sawtooth";
          osc.frequency.setValueAtTime(110, now);
          gain.gain.setValueAtTime(0.3, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
          duration = 0.5;
          break;
        case "powerup":
        case "levelup":
        case "fanfare":
        case "tada":
          osc.type = "triangle";
          osc.frequency.setValueAtTime(330, now);
          osc.frequency.setValueAtTime(440, now + 0.1);
          osc.frequency.setValueAtTime(554, now + 0.2);
          osc.frequency.setValueAtTime(659, now + 0.3);
          gain.gain.setValueAtTime(0.3, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
          duration = 0.55;
          break;
        default: {
          osc.type = "triangle";
          const hash = (preset || "sound").split("").reduce((acc, c) => acc + c.charCodeAt(0), 0);
          const baseFreq = 220 + (hash % 520);
          osc.frequency.setValueAtTime(baseFreq, now);
          osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.35, now + 0.25);
          gain.gain.setValueAtTime(0.25, now);
          gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
          duration = 0.3;
          break;
        }
      }

      activeNodes.add(osc);
      osc.start(now);
      osc.stop(now + duration);

      osc.onended = () => {
        activeNodes.delete(osc);
        if (btnEl) btnEl.classList.remove("playing");
      };
    }

    function playItem(item, btnEl = null, broadcast = true) {
      if (!item) return;

      if (item.url) {
        const audio = new Audio();
        audio.preload = "none";
        audio.src = item.url;
        activeAudios.add(audio);
        if (btnEl) btnEl.classList.add("playing");

        const cleanup = () => {
          activeAudios.delete(audio);
          if (btnEl) btnEl.classList.remove("playing");
        };

        audio.addEventListener("ended", cleanup);
        audio.addEventListener("error", cleanup);
        audio.play().catch(cleanup);
      } else if (item.preset) {
        playSynthPreset(item.preset, btnEl);
      }

      if (broadcast && activeRoom) {
        partyActivityText.textContent = \`PLAYED: \${item.title}\`;
        fetch(\`/api/party?action=play&room=\${encodeURIComponent(activeRoom)}\`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sound: item })
        })
          .then(r => r.json())
          .then(data => {
            if (data.eventId) lastEventId = Math.max(lastEventId, data.eventId);
          })
          .catch(() => {});
      }
    }

    // Party Room Functions
    function generateRoomCode() {
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      let code = "";
      for (let i = 0; i < 5; i++) {
        code += chars[Math.floor(Math.random() * chars.length)];
      }
      return code;
    }

    async function enterParty(code) {
      const clean = (code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
      if (!clean) return;

      activeRoom = clean;
      roomCodeInput.value = clean;
      roomCodeInput.disabled = true;
      joinPartyBtn.style.display = "none";
      createPartyBtn.style.display = "none";
      copyLinkBtn.style.display = "inline-block";
      leavePartyBtn.style.display = "inline-block";

      partyBadge.textContent = \`PARTY: \${clean}\`;
      partyBadge.classList.add("active");
      partyInfo.textContent = "Connected — sounds play for everyone in this room";

      const newUrl = new URL(window.location.href);
      newUrl.searchParams.set("room", clean);
      window.history.replaceState({}, "", newUrl.toString());

      try {
        const res = await fetch(\`/api/party?action=poll&room=\${encodeURIComponent(clean)}\`);
        const data = await res.json();
        lastEventId = data.eventId || 0;
      } catch (e) {
        lastEventId = 0;
      }

      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(pollPartyUpdates, 900);
    }

    function leaveParty() {
      activeRoom = "";
      lastEventId = 0;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }

      roomCodeInput.disabled = false;
      roomCodeInput.value = "";
      joinPartyBtn.style.display = "inline-block";
      createPartyBtn.style.display = "inline-block";
      copyLinkBtn.style.display = "none";
      leavePartyBtn.style.display = "none";

      partyBadge.textContent = "SOLO MODE";
      partyBadge.classList.remove("active");
      partyInfo.textContent = "Create or join a party to sync sounds";
      partyActivityText.textContent = "";

      const newUrl = new URL(window.location.href);
      newUrl.searchParams.delete("room");
      window.history.replaceState({}, "", newUrl.toString());
    }

    async function pollPartyUpdates() {
      if (!activeRoom) return;
      try {
        const res = await fetch(\`/api/party?action=poll&room=\${encodeURIComponent(activeRoom)}\`);
        const data = await res.json();
        if (data && data.eventId && data.eventId > lastEventId) {
          lastEventId = data.eventId;
          if (data.type === "play" && data.sound) {
            partyActivityText.textContent = \`PARTY PLAYED: \${data.sound.title}\`;
            playItem(data.sound, null, false);
          } else if (data.type === "stop") {
            partyActivityText.textContent = "PARTY STOPPED ALL SOUNDS";
            stopAllSounds(false);
          }
        }
      } catch (e) {}
    }

    joinPartyBtn.addEventListener("click", () => {
      getAudioContext();
      enterParty(roomCodeInput.value);
    });

    roomCodeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        getAudioContext();
        enterParty(roomCodeInput.value);
      }
    });

    createPartyBtn.addEventListener("click", () => {
      getAudioContext();
      enterParty(generateRoomCode());
    });

    copyLinkBtn.addEventListener("click", () => {
      navigator.clipboard.writeText(window.location.href).then(() => {
        const oldText = copyLinkBtn.textContent;
        copyLinkBtn.textContent = "Copied!";
        setTimeout(() => {
          copyLinkBtn.textContent = oldText;
        }, 1500);
      });
    });

    leavePartyBtn.addEventListener("click", leaveParty);

    function renderSounds(items) {
      const fragment = document.createDocumentFragment();

      for (const item of items) {
        const btn = document.createElement("button");
        btn.className = "sound-btn";
        btn.type = "button";

        const dot = document.createElement("span");
        dot.className = "dot";

        const label = document.createElement("span");
        label.textContent = item.title || "Sound";

        btn.appendChild(dot);
        btn.appendChild(label);
        btn.addEventListener("click", () => playItem(item, btn, true));
        fragment.appendChild(btn);
      }

      soundGrid.appendChild(fragment);
    }

    async function loadBatch(reset = false) {
      if (isLoading) return;
      isLoading = true;

      if (reset) {
        soundGrid.innerHTML = "";
        nextPage = 1;
        totalShown = 0;
        loadMoreBtn.style.display = "none";
        statusText.textContent = currentMode === "search"
          ? \`SEARCHING FOR "\${currentQuery}"...\`
          : "LOADING SOUNDS...";
      } else {
        loadMoreBtn.disabled = true;
        loadMoreBtn.textContent = "Loading more...";
      }

      try {
        const params = new URLSearchParams({
          mode: currentMode,
          q: currentQuery,
          page: String(nextPage)
        });

        const res = await fetch(\`/api/sounds?\${params.toString()}\`);
        const data = await res.json();
        const sounds = data.sounds || [];

        if (sounds.length > 0) {
          renderSounds(sounds);
          totalShown += sounds.length;
          nextPage++;
          statusText.textContent = \`SHOWING \${totalShown} SOUNDS\`;
          loadMoreBtn.style.display = sounds.length >= 50 ? "inline-block" : "none";
        } else if (totalShown === 0) {
          statusText.textContent = "NO SOUNDS FOUND. TRY ANOTHER SEARCH OR CLICK RANDOM.";
          loadMoreBtn.style.display = "none";
        } else {
          statusText.textContent = \`SHOWING \${totalShown} SOUNDS\`;
          loadMoreBtn.style.display = "none";
        }
      } catch (err) {
        statusText.textContent = "COULD NOT LOAD SOUNDS RIGHT NOW.";
      }

      loadMoreBtn.disabled = false;
      loadMoreBtn.textContent = "Load more";
      isLoading = false;
    }

    searchBtn.addEventListener("click", () => {
      const q = searchInput.value.trim();
      if (!q) return;
      currentMode = "search";
      currentQuery = q;
      loadBatch(true);
    });

    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchBtn.click();
    });

    randomBtn.addEventListener("click", () => {
      currentMode = "random";
      currentQuery = "";
      searchInput.value = "";
      loadBatch(true);
    });

    stopBtn.addEventListener("click", () => stopAllSounds(true));
    loadMoreBtn.addEventListener("click", () => loadBatch(false));

    // Auto-join if ?room=CODE is in the URL
    const initialRoom = new URLSearchParams(window.location.search).get("room");
    if (initialRoom) {
      enterParty(initialRoom);
    }

    loadBatch(true);
  </script>
</body>
</html>`;
