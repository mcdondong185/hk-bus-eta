"use strict";

/* 香港巴士到站小工具
   數據來源：DATA.GOV.HK 官方實時到站 API
   - 九巴／龍運 https://data.etabus.gov.hk/v1/transport/kmb/
   - 城巴       https://rt.data.gov.hk/v2/transport/citybus/
   - 專線小巴   https://data.etagmb.gov.hk/
   冇任何個人預設；「我的最愛」只儲喺用戶自己瀏覽器 localStorage。 */

const API = {
  kmb: "https://data.etabus.gov.hk/v1/transport/kmb",
  ctb: "https://rt.data.gov.hk/v2/transport/citybus",
  gmb: "https://data.etagmb.gov.hk",
};

const OP_LABEL = { kmb: "九巴／龍運", ctb: "城巴", gmb: "專線小巴" };
const REGION_LABEL = { HKI: "港島", KLN: "九龍", NT: "新界" };
const FAV_KEY = "hk-bus-eta-favs-v1";
const WALK_KEY = "hk-bus-eta-walk-minutes";

const state = {
  op: "kmb",
  routeCache: {},      // op -> 原始路線列表
  stopNameCache: {},   // "op:stopId" -> 站名
  current: null,       // 而家睇緊 ETA 嘅 {fav-like} 物件
  currentEtas: [],
  refreshTimer: null,
};

const $ = (id) => document.getElementById(id);

async function fetchJson(url) {
  // 官方列表 API 偶爾會回 403／5xx，重試一次先放棄
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error("HTTP " + res.status);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
    }
  }
  throw lastErr;
}

/* localStorage 喺某啲預覽器／私密模式會掟 error，包住佢唔好累成頁死 */
const store = {
  get(key) { try { return localStorage.getItem(key); } catch (e) { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch (e) { /* 唔儲都用到 */ } },
};

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtClock(date) {
  return date.toLocaleTimeString("zh-HK", {
    hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Hong_Kong",
  });
}

function minutesUntil(date) {
  return Math.round((date.getTime() - Date.now()) / 60000);
}

function isScheduled(remark) {
  return !!remark && (remark.includes("原定") || remark.includes("未開出") || remark.includes("預定"));
}

/* ---------- ETA 查詢（統一格式） ----------
   輸入 fav-like 物件，輸出 [{time: Date, remark, dest}]，最多 3 班。 */
async function fetchEta(item) {
  if (item.op === "kmb") {
    const j = await fetchJson(
      `${API.kmb}/eta/${encodeURIComponent(item.stopId)}/${encodeURIComponent(item.route)}/${encodeURIComponent(item.serviceType)}`);
    return (j.data || [])
      .filter((e) => e.dir === item.bound && e.eta)
      .slice(0, 3)
      .map((e) => ({ time: new Date(e.eta), remark: e.rmk_tc || "", dest: e.dest_tc || item.dest }));
  }
  if (item.op === "ctb") {
    const j = await fetchJson(
      `${API.ctb}/eta/CTB/${encodeURIComponent(item.stopId)}/${encodeURIComponent(item.route)}`);
    return (j.data || [])
      .filter((e) => e.dir === item.bound && e.eta)
      .slice(0, 3)
      .map((e) => ({ time: new Date(e.eta), remark: e.rmk_tc || "", dest: e.dest_tc || item.dest }));
  }
  // 專線小巴
  const j = await fetchJson(
    `${API.gmb}/eta/route-stop/${item.routeId}/${item.routeSeq}/${item.stopSeq}`);
  const list = (j.data && j.data.eta) || [];
  return list.slice(0, 3).map((e) => ({
    time: new Date(e.timestamp),
    remark: e.remarks_tc || "",
    dest: item.dest,
  }));
}

/* ---------- 路線搜尋 ---------- */
async function loadRoutes(op) {
  if (state.routeCache[op]) return state.routeCache[op];
  let data;
  if (op === "kmb") data = (await fetchJson(`${API.kmb}/route/`)).data || [];
  else if (op === "ctb") data = (await fetchJson(`${API.ctb}/route/CTB`)).data || [];
  else data = ((await fetchJson(`${API.gmb}/route`)).data || {}).routes || {};
  state.routeCache[op] = data;
  return data;
}

function routeSortKey(route, query) {
  // 完全吻合排先，其次係數字細嘅排先
  if (route === query) return [0, 0, route];
  const num = parseInt(route, 10);
  return [1, Number.isNaN(num) ? 99999 : num, route];
}


function renderRouteItems(items, statusText) {
  const status = $("search-status");
  const box = $("route-results");
  status.textContent = statusText;
  box.innerHTML = items.map((it, i) => `
    <button type="button" class="route-item" data-idx="${i}">
      <span class="route-badge ${it.op}">${esc(it.route)}</span>
      <span class="route-meta">
        <span class="route-dest">${it.orig ? esc(it.orig) + " → " : ""}${esc(it.dest)}</span>
        ${it.sub ? `<span class="route-sub">${esc(it.sub)}</span>` : ""}
      </span>
      <span class="route-arrow">›</span>
    </button>`).join("");
  box.querySelectorAll(".route-item").forEach((btn) => {
    btn.addEventListener("click", () => selectRoute(items[Number(btn.dataset.idx)]));
  });
}

/* 入啱完整編號嗰陣直接查嗰條線，唔使載入成個路線列表
   （列表 API 偶爾會被官方防火牆回 403，單線 API 穩定好多） */
async function searchExactRoute(query) {
  const items = [];
  if (state.op === "kmb") {
    for (const [bound, dirWord] of [["O", "outbound"], ["I", "inbound"]]) {
      try {
        const j = await fetchJson(`${API.kmb}/route/${encodeURIComponent(query)}/${dirWord}/1`);
        if (j.data && j.data.route) {
          items.push({ op: "kmb", route: j.data.route, bound, serviceType: "1",
            orig: j.data.orig_tc, dest: j.data.dest_tc, sub: "" });
        }
      } catch (e) { /* 呢個方向冇呢條線 */ }
    }
  } else if (state.op === "ctb") {
    try {
      const j = await fetchJson(`${API.ctb}/route/CTB/${encodeURIComponent(query)}`);
      if (j.data && j.data.route) {
        items.push({ op: "ctb", route: j.data.route, bound: "O", orig: j.data.orig_tc, dest: j.data.dest_tc, sub: "" });
        items.push({ op: "ctb", route: j.data.route, bound: "I", orig: j.data.dest_tc, dest: j.data.orig_tc, sub: "" });
      }
    } catch (e) { /* 冇呢條線 */ }
  } else {
    for (const region of ["NT", "KLN", "HKI"]) {
      try {
        const j = await fetchJson(`${API.gmb}/route/${region}/${encodeURIComponent(query)}`);
        if (j.data && j.data.length) {
          items.push({ op: "gmb", route: query, region, orig: "",
            dest: REGION_LABEL[region] + "專線小巴 " + query,
            sub: "撳入去揀方向（同一編號唔同地區係唔同線）" });
        }
      } catch (e) { /* 呢區冇呢條線 */ }
    }
  }
  return items;
}

async function searchRoutes() {
  const query = $("route-input").value.trim().toUpperCase();
  const status = $("search-status");
  const box = $("route-results");
  box.innerHTML = "";
  if (!query) { status.textContent = "入路線編號先，例如 273。"; return; }
  const btn = $("search-btn");
  btn.disabled = true;
  btn.textContent = "搜尋緊…";
  status.textContent = `搜尋緊 ${query}…`;
  try {
    const exact = await searchExactRoute(query);
    if (exact.length) {
      renderRouteItems(exact, `搵到 ${query}，撳一個方向揀上車站：`);
      return;
    }
    const routes = await loadRoutes(state.op);
    const items = [];
    if (state.op === "kmb") {
      routes
        .filter((r) => r.route.toUpperCase().startsWith(query))
        .sort((a, b) => {
          const ka = routeSortKey(a.route, query), kb = routeSortKey(b.route, query);
          return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]) ||
            a.bound.localeCompare(b.bound) || a.service_type.localeCompare(b.service_type);
        })
        .slice(0, 40)
        .forEach((r) => items.push({
          op: "kmb", route: r.route, bound: r.bound, serviceType: r.service_type,
          orig: r.orig_tc, dest: r.dest_tc,
          sub: r.service_type !== "1" ? "特別班次" : "",
        }));
    } else if (state.op === "ctb") {
      routes
        .filter((r) => r.route.toUpperCase().startsWith(query))
        .sort((a, b) => {
          const ka = routeSortKey(a.route, query), kb = routeSortKey(b.route, query);
          return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
        })
        .slice(0, 20)
        .forEach((r) => {
          items.push({ op: "ctb", route: r.route, bound: "O", orig: r.orig_tc, dest: r.dest_tc, sub: "" });
          items.push({ op: "ctb", route: r.route, bound: "I", orig: r.dest_tc, dest: r.orig_tc, sub: "" });
        });
    } else {
      for (const region of ["NT", "KLN", "HKI"]) {
        (routes[region] || [])
          .filter((code) => code.toUpperCase().startsWith(query))
          .forEach((code) => items.push({
            op: "gmb", route: code, region,
            orig: "", dest: REGION_LABEL[region] + "專線小巴 " + code,
            sub: "撳入去揀方向（同一編號唔同地區係唔同線）",
          }));
      }
      items.sort((a, b) => {
        const ka = routeSortKey(a.route, query), kb = routeSortKey(b.route, query);
        return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
      });
      items.splice(40);
    }
    if (!items.length) {
      status.textContent = `搵唔到「${query}」開頭嘅${OP_LABEL[state.op]}路線，check 下編號啱唔啱。`;
      return;
    }
    renderRouteItems(items, `搵到 ${items.length} 個方向／班次，撳一個揀上車站：`);
  } catch (err) {
    status.textContent = "攞唔到路線資料（官方 API 暫時冇回應），等幾秒再撳多次搜尋。";
  } finally {
    btn.disabled = false;
    btn.textContent = "搜尋";
  }
}

/* ---------- 揀路線 → 車站列表 ---------- */
async function selectRoute(item) {
  if (item.op === "gmb" && !item.routeId) return selectGmbVariant(item);
  showStops(item);
}

async function selectGmbVariant(item) {
  const status = $("search-status");
  const box = $("route-results");
  status.textContent = "攞緊方向資料…";
  try {
    const j = await fetchJson(`${API.gmb}/route/${item.region}/${encodeURIComponent(item.route)}`);
    const items = [];
    (j.data || []).forEach((variant) => {
      (variant.directions || []).forEach((dir) => {
        items.push({
          op: "gmb", route: item.route, region: item.region,
          routeId: variant.route_id, routeSeq: dir.route_seq,
          orig: dir.orig_tc, dest: dir.dest_tc,
          sub: (REGION_LABEL[item.region] || "") + " · " + (variant.description_tc || ""),
        });
      });
    });
    if (!items.length) { status.textContent = "呢條線暫時冇方向資料。"; return; }
    status.textContent = `${REGION_LABEL[item.region]} ${item.route} 有 ${items.length} 個方向／班次，撳一個揀上車站：`;
    box.innerHTML = items.map((it, i) => `
      <button type="button" class="route-item" data-idx="${i}">
        <span class="route-badge gmb">${esc(it.route)}</span>
        <span class="route-meta">
          <span class="route-dest">${esc(it.orig)} → ${esc(it.dest)}</span>
          <span class="route-sub">${esc(it.sub)}</span>
        </span>
        <span class="route-arrow">›</span>
      </button>`).join("");
    box.querySelectorAll(".route-item").forEach((btn) => {
      btn.addEventListener("click", () => showStops(items[Number(btn.dataset.idx)]));
    });
  } catch (err) {
    status.textContent = "攞唔到方向資料，遲啲再試。";
  }
}

async function stopName(op, stopId) {
  const key = op + ":" + stopId;
  if (state.stopNameCache[key]) return state.stopNameCache[key];
  const base = op === "kmb" ? API.kmb : API.ctb;
  const j = await fetchJson(`${base}/stop/${encodeURIComponent(stopId)}`);
  const name = (j.data && j.data.name_tc) || stopId;
  state.stopNameCache[key] = name;
  return name;
}

async function showStops(item) {
  const section = $("stops-section");
  const list = $("stop-list");
  const status = $("stops-status");
  section.classList.remove("hidden");
  $("stops-title").textContent = `${item.route} 往 ${item.dest}`;
  status.textContent = "攞緊車站列表…";
  list.innerHTML = "";
  section.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    let stops = []; // {seq, name, etaItem}
    if (item.op === "gmb") {
      const j = await fetchJson(`${API.gmb}/route-stop/${item.routeId}/${item.routeSeq}`);
      stops = ((j.data && j.data.route_stops) || []).map((s) => ({
        seq: s.stop_seq,
        name: s.name_tc,
        etaItem: { ...item, stopSeq: s.stop_seq, stopId: s.stop_id, stopName: s.name_tc },
      }));
    } else {
      const dirWord = item.bound === "O" ? "outbound" : "inbound";
      const url = item.op === "kmb"
        ? `${API.kmb}/route-stop/${encodeURIComponent(item.route)}/${dirWord}/${encodeURIComponent(item.serviceType)}`
        : `${API.ctb}/route-stop/CTB/${encodeURIComponent(item.route)}/${dirWord}`;
      const j = await fetchJson(url);
      const raw = (j.data || []).slice().sort((a, b) => Number(a.seq) - Number(b.seq));
      // 分批攞站名，避免一次過太多請求
      const names = [];
      for (let i = 0; i < raw.length; i += 10) {
        const batch = raw.slice(i, i + 10);
        names.push(...await Promise.all(batch.map((s) =>
          stopName(item.op, s.stop).catch(() => s.stop))));
      }
      stops = raw.map((s, i) => ({
        seq: s.seq,
        name: names[i],
        etaItem: { ...item, stopId: s.stop, stopName: names[i], stopSeq: s.seq },
      }));
    }
    if (!stops.length) {
      status.textContent = "呢個方向暫時冇車站資料（可能係循環線得一個方向）。";
      return;
    }
    status.textContent = "撳你上車嗰個站，即刻睇到站時間：";
    list.innerHTML = stops.map((s, i) => `
      <li><button type="button" class="stop-item" data-idx="${i}">
        <span class="stop-seq">${esc(s.seq)}</span>
        <span class="stop-name">${esc(s.name)}</span>
        <span class="route-arrow">›</span>
      </button></li>`).join("");
    list.querySelectorAll(".stop-item").forEach((btn) => {
      btn.addEventListener("click", () => {
        list.querySelectorAll(".stop-item").forEach((b) => b.classList.remove("selected"));
        btn.classList.add("selected");
        showEta(stops[Number(btn.dataset.idx)].etaItem);
      });
    });
  } catch (err) {
    status.textContent = "攞唔到車站列表，遲啲再試。";
  }
}

/* ---------- ETA 顯示 ---------- */
function etaRowsHtml(etas) {
  if (!etas.length) {
    return `<p class="eta-empty">暫時冇到站時間資料——可能未開車、尾班車已過，或者官方數據未更新。唔好估，遲幾分鐘再更新睇下。</p>`;
  }
  return etas.map((e) => {
    const mins = minutesUntil(e.time);
    const minsHtml = mins <= 0
      ? `<span class="eta-mins soon">即將到達</span>`
      : `<span class="eta-mins${mins <= 3 ? " soon" : ""}">${mins} <small>分鐘</small></span>`;
    const badge = isScheduled(e.remark)
      ? `<span class="badge-scheduled">預定班次</span>`
      : (e.remark ? `<span class="badge-scheduled">${esc(e.remark)}</span>` : "");
    return `<div class="eta-row">${minsHtml}
      <span><span class="eta-clock">${fmtClock(e.time)}</span>
      <span class="eta-dest">往 ${esc(e.dest)}</span> ${badge}</span></div>`;
  }).join("");
}

function updateLeaveResult() {
  const out = $("leave-result");
  const walk = Number($("walk-minutes").value);
  if (!state.currentEtas.length || !Number.isFinite(walk) || $("walk-minutes").value === "") {
    out.textContent = "";
    out.classList.remove("missed");
    return;
  }
  for (const e of state.currentEtas) {
    const leaveBy = new Date(e.time.getTime() - walk * 60000);
    if (leaveBy.getTime() >= Date.now()) {
      out.textContent = `最遲 ${fmtClock(leaveBy)} 出門，趕到 ${fmtClock(e.time)} 嗰班。`;
      out.classList.remove("missed");
      return;
    }
  }
  out.textContent = "嚟緊幾班都趕唔切喇，預早啲出門啦。";
  out.classList.add("missed");
}

async function refreshEta() {
  if (!state.current) return;
  try {
    state.currentEtas = await fetchEta(state.current);
    $("eta-list").innerHTML = etaRowsHtml(state.currentEtas);
  } catch (err) {
    $("eta-list").innerHTML = `<p class="eta-empty">攞唔到到站時間，可能係網絡問題，撳「更新」再試。</p>`;
    state.currentEtas = [];
  }
  updateLeaveResult();
}

function showEta(item) {
  state.current = item;
  const section = $("eta-section");
  section.classList.remove("hidden");
  $("eta-title").textContent = `${item.route} · ${item.stopName}`;
  $("eta-subtitle").textContent = `${OP_LABEL[item.op]}，往 ${item.dest}（更新於 ${fmtClock(new Date())}，每 30 秒自動更新）`;
  $("eta-list").innerHTML = `<p class="eta-empty">查緊到站時間…</p>`;
  updateFavToggle();
  section.scrollIntoView({ behavior: "smooth", block: "start" });
  refreshEta();
  clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => {
    if (!document.hidden) { refreshEta(); renderFavourites(false); }
  }, 30000);
}

/* ---------- 我的最愛（只儲本機） ---------- */
const FAV_CATS = ["work", "daily"];
function favId(item) {
  return [item.cat || "daily", item.op, item.route, item.bound || "", item.serviceType || "",
    item.routeId || "", item.routeSeq || "", item.stopId || "", item.stopSeq || ""].join("|");
}

function loadFavs() {
  try {
    const favs = JSON.parse(store.get(FAV_KEY)) || [];
    favs.forEach((f) => { if (!FAV_CATS.includes(f.cat)) f.cat = "daily"; });
    return favs;
  } catch (e) { return []; }
}

function saveFavs(favs) {
  store.set(FAV_KEY, JSON.stringify(favs));
}

function isFav(item, cat) {
  return loadFavs().some((f) => favId(f) === favId({ ...item, cat }));
}

function updateFavToggle() {
  if (!state.current) return;
  const work = $("fav-toggle-work"), daily = $("fav-toggle-daily");
  const inWork = isFav(state.current, "work"), inDaily = isFav(state.current, "daily");
  work.textContent = inWork ? "✓ 已喺返工路線（撳移除）" : "💼 加入返工路線";
  daily.textContent = inDaily ? "✓ 已喺日常路線（撳移除）" : "⭐ 加入日常路線";
  work.classList.toggle("is-fav", inWork);
  daily.classList.toggle("is-fav", inDaily);
}

async function renderFavourites(scroll) {
  const favs = loadFavs();
  for (const cat of FAV_CATS) {
    const section = $(`fav-${cat}-section`);
    const box = $(`fav-${cat}-list`);
    const list = favs.map((f, i) => ({ f, i })).filter(({ f }) => f.cat === cat);
    if (!list.length) { section.classList.add("hidden"); box.innerHTML = ""; continue; }
    section.classList.remove("hidden");
    box.innerHTML = list.map(({ f, i }) => `
    <div class="fav-item" data-idx="${i}" role="button" tabindex="0" aria-label="${esc(f.route)} ${esc(f.stopName)}">
      <span class="route-badge ${f.op}">${esc(f.route)}</span>
      <span class="route-meta">
        <span class="route-dest">${esc(f.stopName)}</span>
        <span class="route-sub">${OP_LABEL[f.op]}，往 ${esc(f.dest)}</span>
      </span>
      <span class="fav-eta" id="fav-eta-${i}"><span class="clock">查緊…</span></span>
      <button type="button" class="fav-remove" data-remove="${i}" aria-label="移除最愛">✕</button>
    </div>`).join("");
    box.querySelectorAll(".fav-item").forEach((el) => {
      el.addEventListener("click", (ev) => {
        if (ev.target.closest("[data-remove]")) return;
        showEta(loadFavs()[Number(el.dataset.idx)]);
      });
    });
    box.querySelectorAll("[data-remove]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = loadFavs();
        next.splice(Number(btn.dataset.remove), 1);
        saveFavs(next);
        renderFavourites(false);
        updateFavToggle();
      });
    });
  }
  await Promise.all(favs.map(async (f, i) => {
    const cell = $("fav-eta-" + i);
    if (!cell) return;
    try {
      const etas = await fetchEta(f);
      if (!etas.length) { cell.innerHTML = `<span class="clock">暫無資料</span>`; return; }
      const mins = minutesUntil(etas[0].time);
      const next = etas[1] ? ` · 再下一班 ${fmtClock(etas[1].time)}` : "";
      cell.innerHTML = (mins <= 0
        ? `<span class="mins">即將到達</span>`
        : `<span class="mins">${mins} <small>分鐘</small></span>`) +
        `<br><span class="clock">${fmtClock(etas[0].time)}${next}</span>`;
    } catch (err) {
      cell.innerHTML = `<span class="clock">攞唔到資料</span>`;
    }
  }));
  if (scroll) $("fav-work-section").scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- 事件 ---------- */
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t === tab);
      t.setAttribute("aria-selected", t === tab ? "true" : "false");
    });
    state.op = tab.dataset.op;
    $("route-results").innerHTML = "";
    $("search-status").textContent = "";
    $("route-input").focus();
  });
});

$("search-btn").addEventListener("click", searchRoutes);
$("route-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") searchRoutes();
});
$("eta-refresh").addEventListener("click", refreshEta);
document.querySelectorAll(".fav-refresh").forEach((b) => b.addEventListener("click", () => renderFavourites(false)));
$("walk-minutes").addEventListener("input", () => {
  store.set(WALK_KEY, $("walk-minutes").value);
  updateLeaveResult();
});
for (const cat of FAV_CATS) {
  $(`fav-toggle-${cat}`).addEventListener("click", () => {
    if (!state.current) return;
    const favs = loadFavs();
    const item = { ...state.current, cat };
    const idx = favs.findIndex((f) => favId(f) === favId(item));
    if (idx >= 0) favs.splice(idx, 1);
    else favs.push(item);
    saveFavs(favs);
    updateFavToggle();
    renderFavourites(false);
  });
}

const savedWalk = store.get(WALK_KEY);
if (savedWalk !== null) $("walk-minutes").value = savedWalk;
renderFavourites(false);

/* ---------- 深連結：?op=kmb&route=270A&dest=上水&stop=花都廣場 ---------- */
async function initDeepLink() {
  const q = new URLSearchParams(location.search);
  const route = (q.get("route") || "").trim().toUpperCase();
  if (!route) return;
  const op = ["kmb", "ctb", "gmb"].includes(q.get("op")) ? q.get("op") : "kmb";
  document.querySelectorAll(".tab").forEach((t) => {
    const on = t.dataset.op === op;
    t.classList.toggle("active", on);
    t.setAttribute("aria-selected", on ? "true" : "false");
  });
  state.op = op;
  $("route-input").value = route;
  const waitFor = async (fn, tries = 40) => {
    for (let i = 0; i < tries; i++) {
      const el = fn();
      if (el) return el;
      await new Promise((r) => setTimeout(r, 300));
    }
    return null;
  };
  await searchRoutes();
  const dest = (q.get("dest") || "").trim();
  if (dest) {
    const btn = await waitFor(() => [...document.querySelectorAll("#route-results .route-item")]
      .find((b) => b.textContent.includes(dest)));
    if (btn) btn.click();
  }
  const stop = (q.get("stop") || "").trim();
  if (stop) {
    const btn = await waitFor(() => [...document.querySelectorAll("#stop-list .stop-item")]
      .find((b) => b.textContent.includes(stop)));
    if (btn) btn.click();
  }
}
initDeepLink();
