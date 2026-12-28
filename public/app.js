// ---------- Formatação ----------
const nf = new Intl.NumberFormat("pt-BR");
const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });

function fmtBytes(b) {
  if (!b) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log10(b) / 3), u.length - 1);
  return `${(b / 10 ** (i * 3)).toLocaleString("pt-BR", { maximumFractionDigits: i ? 1 : 0 })} ${u[i]}`;
}
const fmt = (v, unit, short = false) =>
  unit === "bytes" ? fmtBytes(v)
  : unit === "ms" ? `${nf.format(Math.round(v ?? 0))} ms`
  : unit === "pct" ? `${(v ?? 0).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`
  : unit === "load" ? (v ?? 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  : short ? compact.format(v ?? 0) : nf.format(Math.round(v ?? 0));
function fmtDuration(sec) {
  if (sec == null) return "—";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}
const fmtDate = (d) => {
  const [y, m, day] = d.split("-");
  return `${day}/${m}`;
};
const fmtDateTime = (iso) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

class ApiError extends Error {
  constructor(status, body) {
    super(`${status} ${typeof body === "string" ? body : JSON.stringify(body)}`);
    this.status = status;
    this.body = body;
  }
}

async function api(path, opts) {
  const res = await fetch(path, { credentials: "same-origin", ...opts });
  if (!res.ok) {
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch {}
    throw new ApiError(res.status, body);
  }
  return res.json();
}

// ---------- Login ----------
function showLogin(msg = "") {
  document.getElementById("login").hidden = false;
  document.getElementById("login-erro").textContent = msg;
  document.getElementById("login-senha").focus();
}

document.getElementById("login-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const input = document.getElementById("login-senha");
  const btn = ev.target.querySelector("button");
  btn.disabled = true;
  try {
    await api("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ senha: input.value }),
    });
    input.value = "";
    document.getElementById("login").hidden = true;
    document.getElementById("alerts").innerHTML = "";
    await start();
  } catch (e) {
    showLogin(e.body?.error ?? "Não foi possível entrar");
    input.select();
  } finally {
    btn.disabled = false;
  }
});

document.getElementById("btn-logout").addEventListener("click", async () => {
  await fetch("/api/logout", { method: "POST" }).catch(() => {});
  location.reload();
});

// ---------- Status ----------
function status(pct, hasData) {
  if (!hasData) return { cls: "none", icon: "–", label: "Sem dados" };
  if (pct >= 0.9) return { cls: "critical", icon: "!", label: "Crítico" };
  if (pct >= 0.7) return { cls: "warning", icon: "!", label: "Atenção" };
  return { cls: "good", icon: "✓", label: "OK" };
}
let PERIOD = { day: "hoje (UTC)", month: "este mês", current: "atual" };

// ---------- Visão geral ----------
async function loadOverview() {
  const o = await api("/api/overview");

  document.getElementById("plan").textContent = o.plan === "paid" ? "Workers Paid" : "Free";
  document.getElementById("traffic-period").textContent = `· desde ${fmtDate(o.monthStart)}`;
  PERIOD = { ...PERIOD, month: o.cicloDia > 1 ? `ciclo desde ${fmtDate(o.monthStart)}` : "este mês" };

  // Última coleta + erros
  const lr = document.getElementById("last-run");
  const alerts = [];
  if (!o.lastRun) {
    lr.textContent = "Nenhuma coleta ainda";
    alerts.push(`<div class="alert warning"><div><b>Nenhum dado coletado ainda.</b> Clique em <b>Atualizar agora</b> para buscar os últimos 31 dias.</div></div>`);
  } else {
    lr.textContent = `Última coleta: ${fmtDateTime(o.lastRun.finished_at)}`;
    if (o.lastRun.errors.length) {
      alerts.push(`<div class="alert"><div><b>Algumas partes da coleta falharam</b> (geralmente falta permissão no token):
        ${o.lastRun.errors.map((e) => `<div><b>${esc(e.step)}</b> <code>${esc(e.message)}</code></div>`).join("")}</div></div>`);
    }
  }
  const crit = o.usage.filter((u) => u.pct >= 0.9 && u.used > 0);
  if (crit.length) {
    alerts.unshift(`<div class="alert"><div><b>Perto do limite:</b> ${crit.map((u) => esc(u.label)).join(", ")}</div></div>`);
  }
  document.getElementById("alerts").innerHTML = alerts.join("");

  // Tráfego
  const t = o.traffic;
  const cacheRate = t.requests ? (t.cachedRequests ?? 0) / t.requests : 0;
  const tiles = [
    { k: "Requisições", v: compact.format(t.requests ?? 0), n: `${nf.format(t.requests ?? 0)} no total` },
    { k: "Banda", v: fmtBytes(t.bytes ?? 0), n: `${fmtBytes(t.cachedBytes ?? 0)} servidos do cache` },
    { k: "Taxa de cache", v: `${(cacheRate * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`, n: "requisições atendidas pelo cache" },
    { k: "Ameaças bloqueadas", v: compact.format(t.threats ?? 0), n: `${compact.format(t.pageViews ?? 0)} pageviews` },
  ];
  document.getElementById("traffic").innerHTML = tiles
    .map((x) => `<div class="tile"><div class="k">${x.k}</div><div class="v">${x.v}</div><div class="n">${x.n}</div></div>`)
    .join("");

  // Cards de uso
  document.getElementById("usage").innerHTML = o.usage.map(usageCard).join("");

  // Bancos de dados (VM e Supabase)
  const dbs = o.databases ?? [];
  document.getElementById("db-section").hidden = !dbs.length;
  const vm = o.vm;
  const vmTiles = vm ? [
    { k: "VM ligada há", v: vm.uptimeSec == null ? "—" : fmtDuration(vm.uptimeSec), n: vm.uptimeSec == null ? "falta a função atom_sistema() na VM" : "desde o último reinício da máquina" },
    { k: "Postgres ligado há", v: fmtDuration(vm.pgUptimeSec), n: "desde o último reinício do banco" },
    { k: "RAM agora", v: vm.memUsed == null ? "—" : fmtBytes(vm.memUsed), n: vm.memTotal ? `de ${fmtBytes(vm.memTotal)} (${Math.round((vm.memUsed / vm.memTotal) * 100)}%)` : "—" },
    { k: "CPU agora", v: vm.load1 == null ? "—" : fmt(vm.load1, "load"), n: vm.cpus ? `carga de 1 min · ${vm.cpus} núcleos` : "—" },
  ] : [];
  const dk = o.disco;
  if (vm) vmTiles.push(dk
    ? { k: "Disco livre", v: fmtBytes(dk.livre), n: `de ${fmtBytes(dk.total)} · ` + (dk.diasParaEncher != null
        ? `enche em ~${dk.diasParaEncher > 3650 ? "mais de 10 anos" : Math.round(dk.diasParaEncher) + " dias"} (+${fmtBytes(dk.crescimentoDia)}/dia)`
        : dk.diasDeDados < 3 ? "previsão após 3 dias de dados" : "sem tendência de crescimento") }
    : { k: "Disco livre", v: "—", n: "falta a função atom_disco() na VM" });
  const vt = document.getElementById("vm-tiles");
  vt.hidden = !vmTiles.length;
  vt.innerHTML = vmTiles.map((x) => `<div class="tile"><div class="k">${x.k}</div><div class="v">${x.v}</div><div class="n">${esc(x.n)}</div></div>`).join("");
  document.getElementById("databases").innerHTML = dbs.map(usageCard).join("");
  const sp = document.getElementById("supa-plan");
  sp.hidden = !dbs.some((d) => d.service === "pg_supa");
  sp.textContent = `Supabase ${o.supabasePlan === "pro" ? "Pro" : "Free"}`;
}

function usageCard(u) {
  const hasLimit = u.limit != null && u.limit > 0;
  const s = hasLimit ? status(u.pct, u.asOf != null) : { cls: "none", icon: "–", label: "Sem limite definido" };
  const w = hasLimit ? Math.min(u.pct, 1) * 100 : 0;
  const color = s.cls === "none" ? "var(--track)" : `var(--${s.cls})`;
  return `<div class="card">
    <div class="row"><span class="label">${esc(u.label)}</span><span class="period">${PERIOD[u.period]}</span></div>
    <div class="val"><b>${fmt(u.used, u.unit, true)}</b>${hasLimit ? ` de ${fmt(u.limit, u.unit, true)}` : ""}</div>
    <div class="meter" role="meter" aria-valuemin="0" aria-valuemax="${hasLimit ? u.limit : 0}" aria-valuenow="${u.used}" aria-label="${esc(u.label)}">
      <span style="width:${w}%;background:${color}"></span></div>
    <div class="row">
      <span class="status ${s.cls}"><span class="dot" aria-hidden="true">${s.icon}</span>${s.label}</span>
      <span class="period">${hasLimit ? (u.pct * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%" : ""}</span>
    </div>
  </div>`;
}

// ---------- Histórico ----------
const METRICS = [
  { service: "zones", metric: "requests", label: "Sites · requisições", unit: "count" },
  { service: "zones", metric: "bytes", label: "Sites · banda", unit: "bytes" },
  { service: "zones", metric: "threats", label: "Sites · ameaças", unit: "count" },
  { service: "workers", metric: "requests", label: "Workers · requisições", unit: "count" },
  { service: "workers", metric: "errors", label: "Workers · erros", unit: "count" },
  { service: "d1", metric: "rowsRead", label: "D1 · linhas lidas", unit: "count" },
  { service: "d1", metric: "rowsWritten", label: "D1 · linhas escritas", unit: "count" },
  { service: "d1", metric: "storageBytes", label: "D1 · armazenamento", unit: "bytes" },
  { service: "r2", metric: "storageBytes", label: "R2 · armazenamento", unit: "bytes" },
  { service: "r2", metric: "classA", label: "R2 · operações Classe A", unit: "count" },
  { service: "r2", metric: "classB", label: "R2 · operações Classe B", unit: "count" },
  { service: "kv", metric: "reads", label: "KV · leituras", unit: "count" },
  { service: "kv", metric: "writes", label: "KV · escritas", unit: "count" },
  { service: "pg_vm", metric: "memUsedAvg", label: "VM · RAM média", unit: "bytes", server: true },
  { service: "pg_vm", metric: "memUsedMax", label: "VM · RAM pico", unit: "bytes", server: true },
  { service: "pg_vm", metric: "loadAvg", label: "VM · CPU carga média", unit: "load", server: true },
  { service: "pg_vm", metric: "connectionsAvg", label: "Postgres VM · conexões (média)", unit: "count", server: true },
  { service: "pg_vm", metric: "storageBytes", label: "Postgres VM · tamanho", unit: "bytes", server: true },
  { service: "pg_vm", metric: "connections", label: "Postgres VM · conexões", unit: "count", server: true },
  { service: "pg_supa", metric: "storageBytes", label: "Supabase · banco", unit: "bytes", server: true },
  { service: "pg_supa", metric: "fileBytes", label: "Supabase · arquivos", unit: "bytes", server: true },
];
let chartDays = 30;
const sel = document.getElementById("metric");
sel.innerHTML = METRICS.map((m, i) => `<option value="${i}">${m.label}</option>`).join("");
sel.addEventListener("change", loadChart);
document.querySelectorAll("[data-days]").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll("[data-days]").forEach((x) => x.classList.toggle("on", x === b));
    chartDays = Number(b.dataset.days);
    loadChart();
  }),
);

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

async function loadChart() {
  const m = METRICS[Number(sel.value)];
  const h = await api(`/api/history?service=${m.service}&metric=${m.metric}&days=${chartDays}${m.server ? "&resource=_servidor" : ""}`);

  // Preenche dias sem dado com 0 (exceto armazenamento, que fica com lacuna)
  const byDate = new Map(h.points.map((p) => [p.date, p.value]));
  const pts = [];
  for (let i = chartDays - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    const v = byDate.get(d);
    pts.push({ date: d, value: v ?? (m.unit === "bytes" ? null : 0) });
  }

  const total = pts.reduce((a, p) => a + (p.value ?? 0), 0);
  const last = [...pts].reverse().find((p) => p.value != null);
  document.getElementById("chart-title").innerHTML =
    `${esc(m.label)} <span class="muted">· ${m.unit === "bytes" && m.metric === "storageBytes"
      ? `atual ${fmt(last?.value ?? 0, m.unit)}`
      : `total ${fmt(total, m.unit)} em ${chartDays} dias`}</span>`;

  document.getElementById("chart-table").innerHTML = `<table><thead><tr><th>Dia</th><th class="num">Valor</th></tr></thead><tbody>
    ${pts.slice().reverse().map((p) => `<tr><td>${fmtDate(p.date)}</td><td class="num">${p.value == null ? "—" : fmt(p.value, m.unit)}</td></tr>`).join("")}
  </tbody></table>`;

  drawLine(document.getElementById("chart"), pts, m.unit);
}

function drawLine(el, pts, unit) {
  const has = pts.some((p) => p.value);
  if (!has) {
    el.innerHTML = `<div class="empty">Sem dados nesse período.</div>`;
    return;
  }
  const W = el.clientWidth, H = el.clientHeight;
  const pad = { l: 56, r: 12, t: 12, b: 26 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const max = niceMax(Math.max(...pts.map((p) => p.value ?? 0)));
  const x = (i) => pad.l + (pts.length === 1 ? iw / 2 : (i / (pts.length - 1)) * iw);
  const y = (v) => pad.t + ih - (v / max) * ih;

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const step = Math.ceil(pts.length / Math.max(2, Math.floor(iw / 70)));

  // Segmentos contínuos (armazenamento pode ter lacunas)
  const segs = [];
  let cur = [];
  pts.forEach((p, i) => {
    if (p.value == null) { if (cur.length) segs.push(cur); cur = []; }
    else cur.push([x(i), y(p.value)]);
  });
  if (cur.length) segs.push(cur);
  const line = segs.map((s) => "M" + s.map((q) => q.join(",")).join("L")).join("");
  const area = segs.map((s) => `M${s[0][0]},${y(0)}L` + s.map((q) => q.join(",")).join("L") + `L${s[s.length - 1][0]},${y(0)}Z`).join("");

  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gráfico de linha">
    <g class="grid">${ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}"/>`).join("")}</g>
    <g class="axis">
      ${ticks.map((t) => `<text x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end">${fmt(t, unit, true)}</text>`).join("")}
      ${pts.map((p, i) => ((pts.length - 1 - i) % step === 0 ? `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${fmtDate(p.date)}</text>` : "")).join("")}
    </g>
    <path class="area" d="${area}"/>
    <path class="line" d="${line}"/>
    <line class="cross" y1="${pad.t}" y2="${pad.t + ih}" visibility="hidden"/>
    <circle class="pt" r="4.5" visibility="hidden"/>
    <rect x="${pad.l}" y="0" width="${iw}" height="${H}" fill="transparent"/>
  </svg>`;

  const svg = el.querySelector("svg");
  const cross = svg.querySelector(".cross");
  const dot = svg.querySelector(".pt");
  const tip = document.getElementById("tooltip");
  const hide = () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hidden = true; };
  svg.addEventListener("pointerleave", hide);
  svg.addEventListener("pointermove", (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((px - pad.l) / iw) * (pts.length - 1))));
    const p = pts[i];
    cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
    if (p.value != null) {
      dot.setAttribute("cx", x(i)); dot.setAttribute("cy", y(p.value)); dot.setAttribute("visibility", "visible");
    } else dot.setAttribute("visibility", "hidden");
    tip.innerHTML = `<div class="muted">${fmtDate(p.date)}</div><b>${p.value == null ? "sem dado" : fmt(p.value, unit)}</b>`;
    tip.hidden = false;
    const tx = ev.clientX + 14, tw = tip.offsetWidth;
    tip.style.left = `${tx + tw > window.innerWidth ? ev.clientX - tw - 14 : tx}px`;
    tip.style.top = `${ev.clientY - 40}px`;
  });
}

// ---------- Recursos ----------
const RES = {
  zones: { label: "Sites", cols: [["requests", "Requisições (mês)", "count"], ["bytes", "Banda (mês)", "bytes"], ["threats", "Ameaças (mês)", "count"]], info: (i) => i?.plan ?? "" },
  workers: { label: "Workers", cols: [["requests", "Requisições (mês)", "count"], ["errors", "Erros (mês)", "count"]], info: (i) => (i?.modified_on ? `atualizado ${fmtDateTime(i.modified_on)}` : "") },
  d1: { label: "D1", cols: [["storageBytes", "Tamanho", "bytes"], ["rowsRead", "Linhas lidas (mês)", "count"], ["rowsWritten", "Linhas escritas (mês)", "count"]], info: () => "" },
  r2: { label: "R2", cols: [["storageBytes", "Tamanho", "bytes"], ["objects", "Objetos", "count"], ["classA", "Classe A (mês)", "count"], ["classB", "Classe B (mês)", "count"]], info: (i) => i?.location ?? "" },
  kv: { label: "KV", cols: [["storageBytes", "Tamanho", "bytes"], ["keys", "Chaves", "count"], ["reads", "Leituras (mês)", "count"], ["writes", "Escritas (mês)", "count"]], info: () => "" },
  pg_vm: { label: "Postgres VM", cols: [["storageBytes", "Tamanho", "bytes"], ["connections", "Conexões", "count"]], info: (i) => (i?.versao ? `servidor · Postgres ${i.versao} · ${i.bancos} bancos` : "") },
  pg_supa: { label: "Supabase", cols: [["storageBytes", "Tamanho", "bytes"], ["connections", "Conexões", "count"], ["fileBytes", "Arquivos", "bytes"]], info: (i) => (i?.versao ? `total · Postgres ${i.versao}` : "") },
  pages: { label: "Pages", cols: [], info: (i) => (i?.last_deploy ? `deploy ${fmtDateTime(i.last_deploy)} · ${i.last_status ?? "?"}${i.branch ? ` · ${i.branch}` : ""}` : "") },
};
let resources = [];
let resTab = "zones";

function renderResources() {
  document.getElementById("res-tabs").innerHTML = Object.entries(RES)
    .filter(([k]) => !k.startsWith("pg_") || resources.some((r) => r.service === k))
    .map(([k, v]) => {
      const n = resources.filter((r) => r.service === k).length;
      return `<button data-tab="${k}" class="${k === resTab ? "on" : ""}">${v.label} <span class="muted">${n}</span></button>`;
    })
    .join("");
  document.querySelectorAll("[data-tab]").forEach((b) =>
    b.addEventListener("click", () => { resTab = b.dataset.tab; renderResources(); }),
  );

  const def = RES[resTab];
  const rows = resources.filter((r) => r.service === resTab);
  if (!rows.length) {
    document.getElementById("resources").innerHTML = `<div class="empty" style="padding:24px">Nenhum recurso encontrado.</div>`;
    return;
  }
  setTimeout(ligarCliquesRecursos);
  const sortKey = def.cols[0]?.[0];
  if (sortKey) rows.sort((a, b) => (b.stats[sortKey] ?? 0) - (a.stats[sortKey] ?? 0));
  document.getElementById("resources").innerHTML = `<table>
    <thead><tr><th>Nome</th><th>Detalhes</th>${def.cols.map((c) => `<th class="num">${c[1]}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr${resTab === "workers" ? ` class="click" data-sistema="${esc(r.name)}"` : ""}>
      <td><b>${esc(r.name)}</b>${resTab === "workers" ? ` <span class="muted">›</span>` : ""}</td>
      <td>${def.info(r.info) ? `<span class="chip">${esc(def.info(r.info))}</span>` : ""}</td>
      ${def.cols.map((c) => `<td class="num">${r.stats[c[0]] == null ? "—" : fmt(r.stats[c[0]], c[2])}</td>`).join("")}
    </tr>`).join("")}</tbody></table>`;
}

function ligarCliquesRecursos() {
  document.querySelectorAll("#resources [data-sistema]").forEach((tr) => tr.addEventListener("click", () => abrirSistema(tr.dataset.sistema)));
}
async function loadResources() {
  resources = (await api("/api/resources")).resources;
  renderResources();
}

// ---------- Ao vivo ----------
const LIVE_MS = 5000;          // atualiza a cada 5 s
const LIVE_POINTS = 60;        // 5 minutos de histórico na tela
const LIVE_MAX_MIN = 30;       // pausa sozinho depois de 30 min (economiza requisições do Worker)
const live = { timer: null, started: 0, prevCpu: null, hist: { cpu: [], mem: [], conn: [] }, on: false };

function spark(values, max) {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return `<svg class="spark" viewBox="0 0 100 36" preserveAspectRatio="none"></svg>`;
  const top = max ?? Math.max(...v, 1);
  const n = values.length;
  const pts = values.map((x, i) => (x == null ? null : [(i / (n - 1)) * 100, 34 - (Math.min(x, top) / top) * 32]));
  const ok = pts.filter(Boolean);
  const line = "M" + ok.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join("L");
  const area = `${line}L${ok[ok.length - 1][0].toFixed(2)},36L${ok[0][0].toFixed(2)},36Z`;
  return `<svg class="spark" viewBox="0 0 100 36" preserveAspectRatio="none" aria-hidden="true"><path class="a" d="${area}"/><path class="l" d="${line}"/></svg>`;
}
const push = (arr, v) => { arr.push(v); if (arr.length > LIVE_POINTS) arr.shift(); };

async function liveTick() {
  if (document.hidden) return;
  if (Date.now() - live.started > LIVE_MAX_MIN * 60_000) return stopLive(`pausado após ${LIVE_MAX_MIN} min`);
  try {
    const r = await api("/api/live");
    let cpuPct = null;
    if (r.cpuTicks && live.prevCpu) {
      const dt = r.cpuTicks.total - live.prevCpu.total;
      const di = r.cpuTicks.ocioso - live.prevCpu.ocioso;
      if (dt > 0) cpuPct = Math.max(0, Math.min(100, (1 - di / dt) * 100));
    }
    live.prevCpu = r.cpuTicks;
    const memPct = r.memTotal ? (r.memUsed / r.memTotal) * 100 : null;
    if (r.cpuTicks) { if (cpuPct != null) push(live.hist.cpu, cpuPct); }
    else push(live.hist.cpu, r.load1);
    push(live.hist.mem, memPct);
    push(live.hist.conn, r.connections.total);

    const pct = (v) => `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
    const cpuTile = r.cpuTicks
      ? { k: "CPU", v: cpuPct == null ? "…" : pct(cpuPct), n: `${r.cpus ?? "?"} núcleos · carga 1 min ${fmt(r.load1, "load")}`, s: spark(live.hist.cpu, 100) }
      : { k: "CPU (carga de 1 min)", v: r.load1 == null ? "—" : fmt(r.load1, "load"), n: r.cpus ? `de ${r.cpus} núcleos · para ver em %, rode scripts/vm-atom-cpu.sql` : "falta a função atom_sistema()", s: spark(live.hist.cpu, r.cpus || null) };
    const tiles = [
      cpuTile,
      { k: "RAM em uso", v: r.memUsed == null ? "—" : fmtBytes(r.memUsed), n: r.memTotal ? `de ${fmtBytes(r.memTotal)} (${pct(memPct)})` : "falta a função atom_sistema()", s: spark(live.hist.mem, 100) },
      { k: "Conexões no Postgres", v: nf.format(r.connections.total), n: `${r.connections.active} ativas · ${r.connections.idle} paradas · máx. ${r.connections.max}`, s: spark(live.hist.conn) },
      { k: "Conexões por banco", v: "", n: "", extra: `<ul class="dbconn">${r.connections.porBanco.map((d) => `<li><span>${esc(d.banco)}</span><b>${d.n}</b></li>`).join("") || "<li>nenhuma</li>"}</ul>` },
    ];
    document.getElementById("live-tiles").innerHTML = tiles.map((x) =>
      `<div class="tile"><div class="k">${x.k}</div>${x.v !== "" ? `<div class="v">${x.v}</div>` : ""}${x.n ? `<div class="n">${esc(x.n)}</div>` : ""}${x.s ?? ""}${x.extra ?? ""}</div>`).join("");
    document.getElementById("live-status").textContent = `· ${new Date(r.at).toLocaleTimeString("pt-BR")}`;
    const lentas = r.lentas ?? [];
    document.getElementById("live-lentas").innerHTML = lentas.length
      ? `<table><thead><tr><th>Banco</th><th>Usuário / app</th><th class="num">Rodando há</th><th>Situação</th><th>SQL</th></tr></thead><tbody>${lentas.map((q) => `<tr>
          <td><b>${esc(q.banco)}</b></td>
          <td>${esc(q.usuario ?? "")}${q.app ? ` <span class="muted">${esc(q.app)}</span>` : ""}</td>
          <td class="num ${q.segundos > 60 ? "bad-txt" : q.segundos > 10 ? "warn-txt" : ""}">${fmtDuration(q.segundos) === "0 min" ? `${Math.round(q.segundos)} s` : fmtDuration(q.segundos)}</td>
          <td>${q.travada ? `<span class="bad-txt">travada esperando outra</span>` : q.espera ? esc(q.espera) : esc(q.estado)}</td>
          <td><div class="sql" title="${esc(q.sql)}">${esc(q.sql)}</div></td></tr>`).join("")}</tbody></table>`
      : `<div class="empty" style="padding:16px">Nenhuma consulta lenta agora. 👍</div>`;
  } catch (e) {
    document.getElementById("live-status").textContent = `· erro: ${e.body?.error ?? e.message}`;
  }
}

function startLive() {
  document.getElementById("live-section").hidden = false;
  if (live.on) return;
  live.on = true;
  live.started = Date.now();
  live.prevCpu = null;
  document.getElementById("live-dot").classList.add("on");
  document.getElementById("btn-live").textContent = "Pausar";
  liveTick();
  live.timer = setInterval(liveTick, LIVE_MS);
}
function stopLive(msg = "pausado") {
  live.on = false;
  clearInterval(live.timer);
  document.getElementById("live-dot").classList.remove("on");
  document.getElementById("btn-live").textContent = "Retomar";
  document.getElementById("live-status").textContent = `· ${msg}`;
}
document.getElementById("btn-live").addEventListener("click", () => (live.on ? stopLive() : startLive()));
document.addEventListener("visibilitychange", () => { if (!document.hidden && live.on) { live.prevCpu = null; liveTick(); } });

// ---------- Alertas ----------
const ALERT_NAMES = { "vm:banco": "Banco da VM", "vm:ram": "RAM", "vm:cpu": "CPU", "vm:conexoes": "Conexões", "vm:travas": "Travas", "vm:disco": "Disco", coleta: "Coleta" };
async function loadAlerts() {
  const a = await api("/api/alertas");
  document.getElementById("alert-canal").textContent = a.canal ? `avisos por ${a.canal}` : "avisos desligados";
  document.getElementById("btn-alert-test").hidden = !a.canal;
  document.getElementById("alert-list").innerHTML = a.ativos.length
    ? `<div class="alert"><div>${a.ativos.map((x) => `<div><b>${esc(ALERT_NAMES[x.key] ?? (x.key.startsWith("site:") ? "Sistema" : x.key.startsWith("cf:") ? "Limite" : x.key))}:</b> ${esc(x.message)} <span class="muted">· desde ${fmtDateTime(x.since)}</span></div>`).join("")}</div></div>`
    : `<div class="alert-ok">✓ Nenhum alerta ativo. ${a.canal ? `Se algo der errado, o aviso chega por ${a.canal}.` : "Para receber avisos por e-mail, configure o Apps Script (veja o README)."}</div>`;
}
document.getElementById("btn-alert-test").addEventListener("click", async (e) => {
  const b = e.currentTarget; b.disabled = true;
  try { await api("/api/alertas/teste", { method: "POST" }); b.textContent = "Enviado ✓"; }
  catch (err) { alert(err.body?.error ?? err.message); }
  finally { setTimeout(() => { b.disabled = false; b.textContent = "Enviar teste"; }, 2500); }
});

// ---------- Sistemas ----------
const upPct = (v) => (v == null ? "—" : `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: v === 1 ? 0 : 2 })}%`);
async function loadSites() {
  const { sites } = await api("/api/sites");
  document.getElementById("sites-section").hidden = !sites.length;
  if (!sites.length) return;
  const down = sites.filter((x) => x.ok === 0);
  document.getElementById("sites-resumo").innerHTML = down.length
    ? `· <span class="bad-txt">${down.length} fora do ar</span>`
    : `· ${sites.length} no ar`;
  document.getElementById("sites").innerHTML = `<table>
    <thead><tr><th>Sistema</th><th>Status</th><th class="num">Resposta</th><th class="num">Disponível 24 h</th><th class="num">Disponível 7 dias</th><th>Última queda</th><th>Endereço</th></tr></thead>
    <tbody>${sites.map((x) => `<tr class="click" data-sistema="${esc(x.name)}" title="Ver o uso de ${esc(x.name)}">
      <td><b>${esc(x.name)}</b> <span class="muted">›</span></td>
      <td>${x.ok == null ? `<span class="st">aguardando</span>` : x.ok ? `<span class="st up">No ar</span>` : `<span class="st down" title="${esc(x.erro)}">Fora do ar</span>`}</td>
      <td class="num">${x.ms == null ? "—" : `${nf.format(x.ms)} ms`}</td>
      <td class="num ${x.up24 != null && x.up24 < 0.99 ? "warn-txt" : ""}">${upPct(x.up24)}</td>
      <td class="num ${x.up7 != null && x.up7 < 0.99 ? "warn-txt" : ""}">${upPct(x.up7)}</td>
      <td>${x.ultimaQueda ? fmtDateTime(x.ultimaQueda) : "—"}</td>
      <td><a href="${esc(x.url)}" target="_blank" rel="noopener" class="muted">${esc(x.url.replace(/^https:\/\//, "").replace(/\/$/, ""))}</a></td>
    </tr>`).join("")}</tbody></table>`;
  document.querySelectorAll("#sites [data-sistema]").forEach((tr) =>
    tr.addEventListener("click", (ev) => { if (ev.target.closest("a")) return; abrirSistema(tr.dataset.sistema); }));
}
document.getElementById("btn-monitor").addEventListener("click", async (e) => {
  const b = e.currentTarget; b.disabled = true; b.textContent = "Testando…";
  try { await api("/api/monitor", { method: "POST" }); await Promise.all([loadSites(), loadAlerts()]); }
  catch (err) { alert(err.body?.error ?? err.message); }
  finally { b.disabled = false; b.textContent = "Testar agora"; }
});

// ---------- Raio-x ----------
let raiox = null, raioxTab = null;
const ago = (iso) => {
  if (!iso) return "nunca";
  const d = (Date.now() - Date.parse(iso)) / 86400_000;
  return d < 1 ? "hoje" : `há ${Math.floor(d)} d`;
};
function renderRaiox() {
  const bancos = raiox?.bancos ?? [];
  document.getElementById("raiox-section").hidden = !raiox?.configurado;
  if (!raiox?.configurado) return;
  if (!bancos.length) {
    document.getElementById("raiox").innerHTML = `<div class="empty" style="padding:24px">Sem dados ainda. Clique em <b>Atualizar agora</b> no topo.</div>`;
    return;
  }
  raioxTab ??= bancos[0].banco;
  document.getElementById("raiox-tabs").innerHTML = bancos.map((b) => `<button data-rx="${esc(b.banco)}" class="${b.banco === raioxTab ? "on" : ""}">${esc(b.banco)}</button>`).join("");
  document.querySelectorAll("[data-rx]").forEach((x) => x.addEventListener("click", () => { raioxTab = x.dataset.rx; renderRaiox(); }));
  const b = bancos.find((x) => x.banco === raioxTab) ?? bancos[0];
  document.getElementById("raiox-data").textContent = `· foto de ${fmtDate(b.data)}${b.desde && b.desde !== b.data ? ` · crescimento desde ${fmtDate(b.desde)}` : ""}`;
  document.getElementById("raiox").innerHTML = `<table>
    <thead><tr><th>Tabela</th><th class="num">Tamanho</th><th class="num">Cresceu</th><th class="num">Linhas</th><th class="num">Linhas mortas</th><th>Último vacuum</th><th>Último analyze</th></tr></thead>
    <tbody>${b.tabelas.map((t) => {
      const mortasPct = t.linhas ? t.mortas / t.linhas : 0;
      return `<tr>
        <td><b>${esc(t.tabela)}</b> <span class="muted">${esc(t.esquema)}</span></td>
        <td class="num">${fmtBytes(t.bytes)}</td>
        <td class="num">${t.crescimento == null ? "—" : t.crescimento > 0 ? `+${fmtBytes(t.crescimento)}` : t.crescimento < 0 ? `−${fmtBytes(-t.crescimento)}` : "0"}</td>
        <td class="num">${compact.format(t.linhas ?? 0)}</td>
        <td class="num ${mortasPct > 0.2 && t.mortas > 1000 ? "warn-txt" : ""}">${compact.format(t.mortas ?? 0)}${t.linhas ? ` <span class="muted">(${Math.round(mortasPct * 100)}%)</span>` : ""}</td>
        <td>${ago(t.ultVacuum)}</td>
        <td>${ago(t.ultAnalyze)}</td>
      </tr>`;
    }).join("")}</tbody></table>`;
}
async function loadRaiox() { raiox = await api("/api/raiox"); renderRaiox(); }

function loadExtras() {
  loadAlerts().catch(() => {});
  loadSites().catch(() => {});
  loadRaiox().catch(() => {});
}

// ---------- Detalhe de um sistema ----------
let detDias = 30;
function abrirSistema(nome) { location.hash = `sistema=${encodeURIComponent(nome)}`; }
function fecharSistema() { history.pushState("", document.title, location.pathname); rotear(); }
document.getElementById("det-voltar").addEventListener("click", fecharSistema);
document.querySelectorAll("[data-ddias]").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("[data-ddias]").forEach((x) => x.classList.toggle("on", x === b));
  detDias = Number(b.dataset.ddias);
  rotear();
}));

function serieDias(points, dias, zero) {
  const by = new Map(points.map((p) => [p.date, p.value]));
  const out = [];
  for (let i = dias - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    const v = by.get(d);
    out.push({ date: d, value: v ?? (zero ? 0 : null) });
  }
  return out;
}

async function rotear() {
  const m = location.hash.match(/^#sistema=(.+)$/);
  document.body.classList.toggle("modo-detalhe", !!m);
  document.getElementById("detalhe").hidden = !m;
  if (!m) return;
  const nome = decodeURIComponent(m[1]);
  window.scrollTo(0, 0);
  document.getElementById("det-nome").textContent = nome;
  document.getElementById("det-sub").textContent = "carregando…";
  document.title = `${nome} · Atom`;
  const box = document.getElementById("det-conteudo");
  try {
    const r = await api(`/api/sistema?nome=${encodeURIComponent(nome)}&dias=${detDias}`);
    renderSistema(r);
  } catch (e) {
    box.innerHTML = `<div class="alert"><div><b>Erro ao carregar:</b> <code>${esc(e.message)}</code></div></div>`;
  }
}
window.addEventListener("hashchange", rotear);

function renderSistema(r) {
  const w = r.worker, s = r.site, b = r.banco;
  const req = w.mes.requests ?? 0, err = w.mes.errors ?? 0;
  document.getElementById("det-sub").textContent = [
    s?.urls?.[0]?.replace(/^https:\/\//, "").replace(/\/$/, ""),
    b ? `banco ${b.nome}` : null,
  ].filter(Boolean).join(" · ");

  const tiles = [];
  if (s) {
    tiles.push({ k: "Status agora", v: s.ok == null ? "—" : s.ok ? `<span class="st up">No ar</span>` : `<span class="st down">Fora do ar</span>`, n: s.ms != null ? `respondeu em ${nf.format(s.ms)} ms` : "" , html: true });
    tiles.push({ k: "Disponível", v: upPct(s.up24), n: `24 h · ${upPct(s.up7)} em 7 dias` });
  }
  if (w.existe) {
    tiles.push({ k: "Requisições no ciclo", v: compact.format(req), n: `${nf.format(req)} no total` });
    tiles.push({ k: "Erros no ciclo", v: compact.format(err), n: req ? `${((err / req) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}% das requisições` : "—" });
  }
  if (b) {
    tiles.push({ k: "Tamanho do banco", v: b.tamanhoAtual == null ? "—" : fmtBytes(b.tamanhoAtual),
      n: b.crescimento == null ? `banco ${b.nome}` : `${b.crescimento >= 0 ? "+" : "−"}${fmtBytes(Math.abs(b.crescimento))} em ${r.dias} dias` });
    const conn = b.conexoes.at(-1)?.value;
    tiles.push({ k: "Conexões no banco", v: conn == null ? "—" : nf.format(conn), n: "na última coleta" });
  }

  const graficos = [];
  if (w.existe) {
    const pick = (m) => w.serie.filter((x) => x.metric === m).map((x) => ({ date: x.date, value: x.v }));
    graficos.push({ id: "g-req", t: "Requisições por dia", pts: serieDias(pick("requests"), r.dias, true), u: "count" });
    graficos.push({ id: "g-err", t: "Erros por dia", pts: serieDias(pick("errors"), r.dias, true), u: "count" });
  }
  if (r.resposta.length) {
    graficos.push({ id: "g-ms", t: "Tempo de resposta (média do dia)", pts: serieDias(r.resposta.map((x) => ({ date: x.date, value: x.ms })), r.dias, false), u: "ms" });
    graficos.push({ id: "g-up", t: "Disponibilidade por dia", pts: serieDias(r.resposta.map((x) => ({ date: x.date, value: x.up * 100 })), r.dias, false), u: "pct" });
  }
  if (b) {
    graficos.push({ id: "g-db", t: `Tamanho do banco ${b.nome}`, pts: serieDias(b.tamanho, r.dias, false), u: "bytes" });
    graficos.push({ id: "g-cn", t: `Conexões no banco ${b.nome}`, pts: serieDias(b.conexoes, r.dias, false), u: "count" });
  }

  const vazio = !tiles.length && !graficos.length;
  document.getElementById("det-conteudo").innerHTML = vazio
    ? `<div class="alert-ok">Ainda não há dados de uso para este sistema. Clique em <b>Atualizar agora</b> na tela principal.</div>`
    : `<div class="tiles">${tiles.map((x) => `<div class="tile"><div class="k">${x.k}</div><div class="v">${x.html ? x.v : esc(x.v)}</div><div class="n">${esc(x.n)}</div></div>`).join("")}</div>
      <div class="det-grid">${graficos.map((g) => `<div class="panel"><div class="chart-title">${esc(g.t)}</div><div class="chart" id="${g.id}"></div></div>`).join("")}</div>
      ${b && b.tabelas.length ? `<div class="panel" style="margin-top:12px"><div class="chart-title">Maiores tabelas de ${esc(b.nome)}</div><table>
        <thead><tr><th>Tabela</th><th class="num">Tamanho</th><th class="num">Linhas</th><th class="num">Linhas mortas</th><th>Último vacuum</th></tr></thead>
        <tbody>${b.tabelas.map((t) => `<tr><td><b>${esc(t.tabela)}</b> <span class="muted">${esc(t.esquema)}</span></td><td class="num">${fmtBytes(t.bytes)}</td><td class="num">${compact.format(t.linhas ?? 0)}</td><td class="num">${compact.format(t.mortas ?? 0)}</td><td>${ago(t.ultVacuum)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${r.quedas.length ? `<div class="panel" style="margin-top:12px"><div class="chart-title">Últimas quedas</div><table>
        <thead><tr><th>Quando</th><th>Resposta</th></tr></thead>
        <tbody>${r.quedas.map((q) => `<tr><td>${fmtDateTime(q.at)}</td><td>${esc(q.status ? `HTTP ${q.status}` : q.erro ?? "sem resposta")}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
  for (const g of graficos) drawLine(document.getElementById(g.id), g.pts, g.u);
}

// ---------- Coleta manual ----------
document.getElementById("btn-collect").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  btn.disabled = true;
  btn.textContent = "Coletando…";
  try {
    // Primeira coleta faz backfill de 31 dias; depois só hoje e ontem.
    const first = document.getElementById("last-run").textContent.startsWith("Nenhuma");
    await api(`/api/collect?days=${first ? 31 : 2}`, { method: "POST" });
    await loadAll();
    loadExtras();
  } catch (err) {
    alert(`Falha na coleta: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Atualizar agora";
  }
});

async function loadAll() {
  await Promise.all([loadOverview(), loadChart(), loadResources()]);
}
let rt;
window.addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(loadChart, 150); });
async function start() {
  try {
    await loadAll();
    const me = await api("/api/me").catch(() => null);
    document.getElementById("btn-logout").hidden = me?.login !== "senha";
    if (me?.live) startLive();
    loadExtras();
    rotear();
  } catch (e) {
    if (e.status === 401 && e.body?.login === "senha") return showLogin();
    const hint = e.status === 401 && e.body?.login === "local"
      ? " — nenhum login configurado: cadastre o secret ATOM_SENHA no GitHub e publique de novo."
      : "";
    document.getElementById("alerts").innerHTML = `<div class="alert"><div><b>Erro ao carregar:</b> <code>${esc(e.message)}</code>${esc(hint)}</div></div>`;
  }
}
start();
