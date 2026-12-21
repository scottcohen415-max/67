export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (u.pathname === "/api") {
      const q = u.searchParams.get("q") || "";
      const p = u.searchParams.get("p") || "1";
      const host = "https://www." + "myinstants.com";
      const target = q ? `${host}/en/search/?name=${encodeURIComponent(q)}&page=${p}` : `${host}/en/index/us/?page=${p}`;
      const res = await fetch(target, { headers: { "User-Agent": "Mozilla/5.0" } });
      const html = await res.text();
      const out = [];
      const rx = /play\('([^']+\.mp3)'[\s\S]*?class="instant-link[^"]*">([^<]+)<\/a>/g;
      let m;
      while ((m = rx.exec(html)) !== null) {
        out.push({ u: m[1].startsWith("http") ? m[1] : host + m[1], n: m[2].trim() });
      }
      return Response.json(out);
    }
    return env.ASSETS.fetch(req);
  }
};
