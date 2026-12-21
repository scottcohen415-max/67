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

    // Route 2: Live Internet Archive Audio Search & Random Discovery (Zero API key needed!)
    if (url.pathname === "/api/sounds") {
      const mode = url.searchParams.get("mode") || "random";
      const q = (url.searchParams.get("q") || "").trim();
      const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10));
      const seed = parseInt(url.searchParams.get("seed") || "1", 10) || 1;
      const pageSize = 50;

      // Priority 1: Optional Freesound API if user added FREESOUND_API_KEY
      if (env && env.FREESOUND_API_KEY) {
        try {
          const queryTerm = mode === "search" && q ? q : "meme sound effect";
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

            return jsonResponse({ sounds, hasMore: sounds.length === pageSize });
          }
        } catch (err) {}
      }

      // Priority 2: Built-in Internet Archive Public Audio Search (Zero API key required!)
      try {
        let searchQuery = "";
        let sortQuery = "";

        if (mode === "search" && q) {
          const safeQ = q.replace(/["\\]/g, " ").trim();
          searchQuery = `mediatype:audio AND (${safeQ}) AND format:(VBR MP3)`;
          sortQuery = "downloads desc";
        } else {
          // Random/Recommended Memes & Sound Effects from Internet Archive
          const topics = [
            "meme sound effects",
            "funny sound effects",
            "gaming sound effects",
            "cartoon sound effects",
            "arcade sound effects",
            "sfx comedy",
            "retro game sounds"
          ];
          const pickedTopic = topics[seed % topics.length];
          searchQuery = `mediatype:audio AND (${pickedTopic}) AND format:(VBR MP3)`;
          sortQuery = "downloads desc";
        }

        const iaUrl = new URL("https://archive.org/advancedsearch.php");
        iaUrl.searchParams.set("q", searchQuery);
        iaUrl.searchParams.append("fl[]", "identifier");
        iaUrl.searchParams.append("fl[]", "title");
        iaUrl.searchParams.set("sort[]", sortQuery);
        iaUrl.searchParams.set("rows", "25");
        iaUrl.searchParams.set("page", String(page));
        iaUrl.searchParams.set("output", "json");

        const iaRes = await fetch(iaUrl.toString(), {
          headers: { "User-Agent": "scotty.website-soundboard/1.0" }
        });

        if (iaRes.ok) {
          const iaData = await iaRes.json();
          const docs = (iaData.response && iaData.response.docs) || [];

          // Fetch track metadata in parallel for top matching items to extract individual MP3 clips
          const itemSlice = docs.slice(0, 12);
          const metaResults = await Promise.all(
            itemSlice.map(async (doc) => {
              try {
                const mRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(doc.identifier)}/files`);
                if (!mRes.ok) return [];
                const mData = await mRes.json();
                const files = mData.result || [];
                const mp3s = files
                  .filter(f => f.name && f.name.toLowerCase().endsWith(".mp3"))
                  .slice(0, 8);

                return mp3s.map(f => {
                  const cleanFile = f.name
                    .split("/")
                    .pop()
                    .replace(/\.mp3$/i, "")
                    .replace(/[_-]+/g, " ")
                    .trim();
                  const label = cleanFile.length > 2 ? cleanFile : (doc.title || doc.identifier);
                  return {
                    title: label.slice(0, 60),
                    url: `https://archive.org/download/${encodeURIComponent(doc.identifier)}/${encodeURIComponent(f.name)}`,
                    source: "archive"
                  };
                });
              } catch (e) {
                return [];
              }
            })
          );

          let combined = metaResults.flat();

          // Filter individual track names when user searched a specific term
          if (mode === "search" && q) {
            const lowerQ = q.toLowerCase();
            const exactMatches = combined.filter(s => s.title.toLowerCase().includes(lowerQ));
            if (exactMatches.length >= 5) {
              combined = exactMatches;
            }
          } else {
            combined = seededShuffle(combined, seed + page);
          }

          const finalSounds = combined.slice(0, pageSize);
          if (finalSounds.length > 0) {
            return jsonResponse({
              sounds: finalSounds,
              hasMore: docs.length >= 12
            });
          }
        }
      } catch (err) {}

      return jsonResponse({ sounds: [], hasMore: false });
    }

    // Route 3: Serve white/black scotty.website UI with Party Join + Meme Quick Tags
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

function seededShuffle(array, seed) {
  const arr = [...array];
  let s = seed >>> 0;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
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
      max-width: 760px;
      border: 2px solid #000000;
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 16px;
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
      max-width: 760px;
      margin-bottom: 14px;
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

    .tags-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      justify-content: center;
      width: 100%;
      max-width: 760px;
      margin-bottom: 24px;
    }

    .tag-btn {
      border: 1.5px solid #000000;
      border-radius: 999px;
      padding: 6px 14px;
      font-size: 12px;
      font-weight: 700;
      background-color: #ffffff;
      color: #000000;
      cursor: pointer;
    }

    .tag-btn:hover {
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
    <input id="searchInput" class="search-box" type="text" placeholder="Search memes, gaming, cartoon, or any sound..." />
    <button id="searchBtn" class="btn-search" type="button">Search</button>
    <button id="randomBtn" class="btn-random" type="button">Random</button>
    <button id="stopBtn" class="btn-stop" type="button">Stop All</button>
  </div>

  <!-- Recommended Meme & Category Quick Tags -->
  <div class="tags-bar">
    <button class="tag-btn" type="button" data-q="meme">Memes</button>
    <button class="tag-btn" type="button" data-q="roblox">Roblox</button>
    <button class="tag-btn" type="button" data-q="minecraft">Minecraft</button>
    <button class="tag-btn" type="button" data-q="fortnite">Fortnite</button>
    <button class="tag-btn" type="button" data-q="cartoon">Cartoon</button>
    <button class="tag-btn" type="button" data-q="explosion">Explosion</button>
    <button class="tag-btn" type="button" data-q="scream">Scream</button>
    <button class="tag-btn" type="button" data-q="bruh">Bruh / Vine</button>
  </div>

  <div class="status">
    <span id="statusText">LOADING MEME SOUNDS...</span>
    <span id="partyActivityText"></span>
  </div>

  <div id="soundGrid" class="grid"></div>

  <div class="load-more-wrap">
    <button id="loadMoreBtn" class="btn-load-more" type="button" style="display: none;">Load more</button>
  </div>

  <script>
    let currentMode = "random";
    let currentQuery = "";
    let currentSeed = Math.floor(Math.random() * 1000000) + 1;
    let nextPage = 1;
    let isLoading = false;
    let totalShown = 0;

    // Party state
    let activeRoom = "";
    let lastEventId = 0;
    let pollTimer = null;

    const activeAudios = new Set();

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

    function stopAllSounds(broadcast = true) {
      activeAudios.forEach((audio) => {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch (e) {}
      });
      activeAudios.clear();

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

    function playItem(item, btnEl = null, broadcast = true) {
      if (!item || !item.url) return;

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

    joinPartyBtn.addEventListener("click", () => enterParty(roomCodeInput.value));
    roomCodeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") enterParty(roomCodeInput.value);
    });
    createPartyBtn.addEventListener("click", () => enterParty(generateRoomCode()));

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
          : "LOADING MEME SOUNDS...";
      } else {
        loadMoreBtn.disabled = true;
        loadMoreBtn.textContent = "Loading more...";
      }

      try {
        const params = new URLSearchParams({
          mode: currentMode,
          q: currentQuery,
          page: String(nextPage),
          seed: String(currentSeed)
        });

        const res = await fetch(\`/api/sounds?\${params.toString()}\`);
        const data = await res.json();
        const sounds = data.sounds || [];

        if (sounds.length > 0) {
          renderSounds(sounds);
          totalShown += sounds.length;
          nextPage++;
          statusText.textContent = \`SHOWING \${totalShown} SOUNDS\`;
          if (data.hasMore) {
            loadMoreBtn.style.display = "inline-block";
            loadMoreBtn.disabled = false;
            loadMoreBtn.textContent = "Load more";
          } else {
            loadMoreBtn.style.display = "none";
          }
        } else if (totalShown === 0) {
          statusText.textContent = "NO SOUNDS FOUND. TRY ANOTHER SEARCH OR CLICK A TAG.";
          loadMoreBtn.style.display = "none";
        } else {
          statusText.textContent = \`SHOWING \${totalShown} SOUNDS\`;
          loadMoreBtn.style.display = "none";
        }
      } catch (err) {
        statusText.textContent = "COULD NOT LOAD SOUNDS RIGHT NOW.";
        loadMoreBtn.disabled = false;
        loadMoreBtn.textContent = "Load more";
      }

      isLoading = false;
    }

    function triggerSearch(q) {
      const cleanQ = (q || "").trim();
      if (!cleanQ) return;
      searchInput.value = cleanQ;
      currentMode = "search";
      currentQuery = cleanQ;
      loadBatch(true);
    }

    searchBtn.addEventListener("click", () => triggerSearch(searchInput.value));
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") triggerSearch(searchInput.value);
    });

    document.querySelectorAll(".tag-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        triggerSearch(btn.getAttribute("data-q"));
      });
    });

    randomBtn.addEventListener("click", () => {
      currentMode = "random";
      currentQuery = "";
      currentSeed = Math.floor(Math.random() * 1000000) + 1;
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
