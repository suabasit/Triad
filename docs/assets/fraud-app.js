/* Triad · Ring Detector web app. Author: Ahmad Basit. MIT License. */
(function () {
  "use strict";
  const REPO_URL = "https://github.com/suabasit/Triad";
  const F = window.FraudEngine;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const fmt = (n) => Math.round(n).toLocaleString("en-US");
  const money = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const short = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "k" : fmt(n));
  const pct = (x) => (x * 100).toFixed(1) + "%";
  const ts = (t) => new Date(t * 1000).toISOString().slice(0, 16).replace("T", " ");
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  const TYP_COLOR = { cycle: "#f87171", fan_out: "#f2a541", fan_in: "#a78bfa", scatter_gather: "#6c8cff", layering_chain: "#34d399" };
  const REASON_LABEL = {
    cycle: "Cycle", sg_source: "S-G source", sg_sink: "S-G collector", sg_mid: "S-G mule", chain_end: "Chain end", chain_mid: "Chain hop",
    short_chain_end: "Short chain end", short_chain_mid: "Short chain hop", fan_center: "Fan centre", fan_leaf: "Fan leaf",
    structuring: "Structuring", passthrough: "Pass-through",
  };
  const TYP_ORDER = ["cycle", "fan_out", "fan_in", "scatter_gather", "layering_chain"];
  const FIELDS = [["src", "Sender"], ["dst", "Receiver"], ["amount", "Amount"], ["time", "Timestamp"], ["label", "Label (optional)"], ["ring", "Ring id (optional)"]];

  const state = { rows: null, cols: null, T: [], name: "", result: null, charts: {}, selected: null, caseOfAccount: new Map() };

  /* ------------------------------------------------------------ data */
  async function loadDemo() {
    $("#dataInfo").textContent = "Loading demo bank…";
    const text = await (await fetch("data/transactions-demo.csv")).text();
    setData(text, "Demo bank (synthetic)", false);
  }

  function setData(text, name, showMap) {
    try {
      state.rows = F.parseCSV(text);
      if (state.rows.length < 2) throw new Error("The file has no data rows.");
      state.cols = F.detectColumns(state.rows[0]);
      state.name = name;
      renderColMap(showMap);
      buildTransactions();
    } catch (e) {
      $("#dataInfo").innerHTML = `<span class="down">${esc(e.message)}</span>`;
    }
  }

  function buildTransactions() {
    try {
      state.T = F.toTransactions(state.rows, state.cols);
      if (!state.T.length) throw new Error("No usable transactions: check the column mapping.");
      const accts = new Set(); state.T.forEach((x) => { accts.add(x.src); accts.add(x.dst); });
      const labelled = state.T.some((x) => x.label !== null);
      $("#dataInfo").innerHTML = `<b>${fmt(state.T.length)}</b> transactions · <b>${fmt(accts.size)}</b> accounts<br>` +
        `${ts(state.T[0].t)} → ${ts(state.T[state.T.length - 1].t)} UTC` + (labelled ? "<br>Ground-truth labels found ✓" : "");
      run();
    } catch (e) {
      $("#dataInfo").innerHTML = `<span class="down">${esc(e.message)}</span>`;
    }
  }

  function renderColMap(show) {
    const box = $("#colMap");
    box.classList.toggle("hidden", !show);
    if (!show) return;
    const header = state.rows[0];
    box.innerHTML = `<div class="hint" style="margin-bottom:6px">Detected columns: fix any that are wrong.</div>` + FIELDS.map(([f, label]) =>
      `<label class="field inline compact"><span>${label}</span><select data-f="${f}"><option value="">-</option>` +
      header.map((h, i) => `<option value="${i}" ${state.cols[f] === i ? "selected" : ""}>${esc(h)}</option>`).join("") + `</select></label>`).join("");
    box.querySelectorAll("select").forEach((s) => s.addEventListener("change", () => {
      if (s.value === "") delete state.cols[s.dataset.f]; else state.cols[s.dataset.f] = +s.value;
      buildTransactions();
    }));
  }

  function params() {
    return {
      window_hours: +$("#pWindow").value, hop_hours: +$("#pHop").value, ratio_lo: +$("#pRatio").value,
      fan_min: +$("#pFan").value, min_amount: +$("#pMin").value || 0, structuring_threshold: +$("#pStruct").value || 10000,
      risk_threshold: +$("#pThr").value,
    };
  }

  function syncLabels() {
    $("#vWindow").textContent = `${$("#pWindow").value} h`;
    $("#vHop").textContent = `${$("#pHop").value} h`;
    $("#vRatio").textContent = `≥ ${Math.round($("#pRatio").value * 100)}%`;
    $("#vFan").textContent = $("#pFan").value;
    $("#vThr").textContent = $("#pThr").value;
  }

  function run() {
    if (!state.T.length) return;
    const btn = $("#runBtn");
    btn.disabled = true; btn.textContent = "Detecting…";
    setTimeout(() => {
      const t0 = performance.now();
      try {
        state.result = F.analyze(state.T, params());
      } catch (e) {
        alert("Detection failed: " + e.message);
        btn.disabled = false; btn.textContent = "Detect rings";
        return;
      }
      const ms = performance.now() - t0;
      state.caseOfAccount = new Map();
      state.result.cases.forEach((c) => c.accounts.forEach((a) => { if (!state.caseOfAccount.has(a)) state.caseOfAccount.set(a, c.id); }));
      $("#runInfo").textContent = `Analysed ${fmt(state.T.length)} transactions in ${ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s"}.`;
      btn.disabled = false; btn.textContent = "Detect rings";
      renderAll();
    }, 20);
  }

  /* ------------------------------------------------------- overview */
  function renderAll() {
    const r = state.result;
    renderStats(r);
    renderMetrics(r);
    renderCharts(r);
    $("#topCases").innerHTML = r.cases.length ? r.cases.slice(0, 6).map(caseCard).join("") : `<p class="muted">No cases at this threshold.</p>`;
    bindCaseCards($("#topCases"));
    renderCaseList();
    state.selected = r.cases[0] ? r.cases[0].id : null;
    renderCaseDetail();
    renderAccounts();
  }

  function renderStats(r) {
    const s = r.stats;
    const card = (v, k, cls = "") => `<div class="card mini ${cls}"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    $("#statCards").innerHTML =
      card(fmt(s.transactions), "transactions") + card(fmt(s.accounts), "accounts") + card(short(s.volume), "total volume") +
      card(fmt(s.cases), "cases to review", "alert") + card(fmt(s.flagged_accounts), "accounts flagged", "alert") +
      card(short(s.flagged_volume), "volume in cases", "alert");
  }

  function renderMetrics(r) {
    const panel = $("#accuracyPanel");
    if (!r.metrics) { panel.classList.add("hidden"); return; }
    panel.classList.remove("hidden");
    const m = r.metrics;
    const gauge = (label, v, sub) => `<div class="metric"><div class="mv">${pct(v)}</div><div class="mk">${label}</div>
      <div class="mbar"><i style="width:${v * 100}%"></i></div><div class="ms">${sub}</div></div>`;
    $("#metrics").innerHTML =
      gauge("Account precision", m.accounts.precision, `${m.accounts.tp} of ${m.accounts.tp + m.accounts.fp} flagged accounts are launderers`) +
      gauge("Account recall", m.accounts.recall, `${m.accounts.tp} of ${m.accounts.tp + m.accounts.fn} laundering accounts caught`) +
      gauge("Rings detected", m.rings.recall, `${m.rings.detected} of ${m.rings.total} rings (≥ half their accounts flagged)`) +
      gauge("Transaction recall", m.transactions.recall, `${m.transactions.tp} of ${m.transactions.tp + m.transactions.fn} laundering transfers inside a case`);
  }

  Chart.defaults.color = "#8b93a7";
  Chart.defaults.font.family = "Inter, system-ui, sans-serif";
  Chart.defaults.borderColor = "#222a39";

  function renderCharts(r) {
    Object.values(state.charts).forEach((c) => c.destroy());
    const p = r.stats.patterns;
    state.charts.typ = new Chart($("#typChart"), {
      type: "bar",
      data: { labels: TYP_ORDER.map((t) => F.TYPOLOGY_NAMES[t]), datasets: [{ data: TYP_ORDER.map((t) => p[t]), backgroundColor: TYP_ORDER.map((t) => TYP_COLOR[t]), borderRadius: 5 }] },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
        scales: { x: { grid: { color: "#222a39" }, ticks: { precision: 0 } }, y: { grid: { display: false } } } },
    });
    const bins = new Array(20).fill(0);
    r.accounts.forEach((a) => { bins[Math.min(19, Math.floor(a.score / 5))]++; });
    const thr = r.params.risk_threshold;
    state.charts.risk = new Chart($("#riskChart"), {
      type: "bar",
      data: { labels: bins.map((_, i) => `${i * 5}`), datasets: [{ data: bins, backgroundColor: bins.map((_, i) => (i * 5 >= thr ? "#f87171" : "#4a5266")), borderRadius: 3, barPercentage: 0.95, categoryPercentage: 1 }] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { title: (it) => `risk ${it[0].label}–${+it[0].label + 5}`, label: (it) => `${it.raw} accounts` } } },
        scales: { x: { title: { display: true, text: "risk score" }, grid: { display: false } }, y: { type: "logarithmic", title: { display: true, text: "accounts (log)" }, grid: { color: "#222a39" },
          ticks: { callback: (v) => ([1, 10, 100, 1000, 10000].includes(v) ? v : "") } } } },
      plugins: [{ id: "thr", afterDatasetsDraw(c) { const x = c.scales.x.getPixelForValue(thr / 5) - (c.scales.x.getPixelForValue(1) - c.scales.x.getPixelForValue(0)) / 2; const { ctx, chartArea: a } = c; ctx.save(); ctx.setLineDash([5, 4]); ctx.strokeStyle = "#f87171"; ctx.beginPath(); ctx.moveTo(x, a.top); ctx.lineTo(x, a.bottom); ctx.stroke(); ctx.restore(); } }],
    });
    const day0 = Math.floor(r.stats.start / 86400);
    const nDays = Math.floor(r.stats.end / 86400) - day0 + 1;
    const total = new Array(nDays).fill(0), flagged = new Array(nDays).fill(0);
    state.T.forEach((x) => { total[Math.floor(x.t / 86400) - day0] += x.amount; });
    r.cases.forEach((c) => c.tx_index.forEach((i) => { const x = state.T[i]; flagged[Math.floor(x.t / 86400) - day0] += x.amount; }));
    const labels = total.map((_, i) => new Date((day0 + i) * 86400000).toISOString().slice(5, 10));
    state.charts.day = new Chart($("#dayChart"), {
      data: { labels, datasets: [
        { type: "bar", label: "In flagged cases", data: flagged, backgroundColor: "#f87171", borderRadius: 3, stack: "s" },
        { type: "bar", label: "Other volume", data: total.map((v, i) => v - flagged[i]), backgroundColor: "#2b3346", borderRadius: 3, stack: "s" },
      ] },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: (it) => `${it.dataset.label}: ${money(it.raw)}` } } },
        scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, ticks: { callback: (v) => short(v) }, grid: { color: "#222a39" } } } },
    });
  }

  /* ---------------------------------------------------------- cases */
  function chips(types) { return types.map((t) => `<span class="chip" style="--c:${TYP_COLOR[t]}">${F.TYPOLOGY_NAMES[t]}</span>`).join(""); }
  function riskBadge(r) { return `<span class="risk ${r >= 75 ? "hi" : r >= 50 ? "mid" : "lo"}">${Math.round(r)}</span>`; }

  function truthOf(c) {
    if (!state.result.metrics) return null;
    const rings = new Map();
    let bad = 0;
    c.tx_index.forEach((i) => { const x = state.T[i]; if (x.label) { bad++; if (x.ring) rings.set(x.ring, (rings.get(x.ring) || 0) + 1); } });
    return { bad, total: c.tx_index.length, rings: [...rings.keys()] };
  }

  function caseCard(c) {
    const tr = truthOf(c);
    const truth = tr ? (tr.bad ? `<span class="gt yes" title="Ground truth">✓ ${esc(tr.rings.join(", ")) || "laundering"}</span>` : `<span class="gt no" title="Ground truth">✗ no laundering</span>`) : "";
    return `<div class="case-card ${state.selected === c.id ? "sel" : ""}" data-id="${c.id}">
      <div class="cc-top">${riskBadge(c.risk)}<b>${c.id}</b><span class="cc-amt">${money(c.total_amount)}</span></div>
      <div class="cc-chips">${chips(c.typologies)}</div>
      <div class="cc-meta">${c.accounts.length} accounts · ${c.tx_index.length} transfers · ${ts(c.start).slice(0, 10)} ${truth}</div></div>`;
  }

  function bindCaseCards(el) {
    el.querySelectorAll(".case-card").forEach((n) => n.addEventListener("click", () => openCase(n.dataset.id)));
  }

  function openCase(id) {
    state.selected = id;
    switchTab("cases");
    renderCaseList();
    renderCaseDetail();
    const el = document.querySelector(`#caseList .case-card[data-id="${id}"]`);
    if (el) el.scrollIntoView({ block: "nearest" });
  }

  function renderCaseList() {
    const r = state.result;
    if (!r) return;
    const q = $("#caseSearch").value.trim().toLowerCase();
    const typ = $("#caseType").value;
    const list = r.cases.filter((c) => (!typ || c.typologies.includes(typ)) && (!q || c.accounts.some((a) => a.toLowerCase().includes(q))));
    $("#caseCount").textContent = `Cases (${list.length}${list.length !== r.cases.length ? " of " + r.cases.length : ""})`;
    $("#caseList").innerHTML = list.map(caseCard).join("") || `<p class="muted">No matching cases.</p>`;
    bindCaseCards($("#caseList"));
  }

  function renderCaseDetail() {
    const r = state.result;
    const box = $("#caseDetail");
    const c = r && r.cases.find((x) => x.id === state.selected);
    if (!c) { box.innerHTML = `<p class="muted">No case selected.</p>`; return; }
    const tr = truthOf(c);
    const truth = tr ? (tr.bad
      ? `<span class="gt yes">Ground truth: ${tr.bad}/${tr.total} transfers are laundering${tr.rings.length ? " (ring " + esc(tr.rings.join(", ")) + ")" : ""}</span>`
      : `<span class="gt no">Ground truth: no laundering. This is a false alarm (innocent look-alike)</span>`) : "";
    const hours = Math.max(1, Math.round((c.end - c.start) / 3600));
    box.innerHTML = `
      <div class="cd-head">
        <div><h2>${c.id} ${riskBadge(c.risk)}</h2><div class="cc-chips">${chips(c.typologies)}</div></div>
        <div class="btns"><button class="btn ghost small" id="caseMd">Case report (.md)</button><button class="btn ghost small" id="caseCsv">Transfers CSV</button></div>
      </div>
      <div class="cd-stats">
        <div><b>${money(c.total_amount)}</b><span>moved</span></div>
        <div><b>${c.accounts.length}</b><span>accounts</span></div>
        <div><b>${c.tx_index.length}</b><span>transfers</span></div>
        <div><b>${hours < 48 ? hours + " h" : (hours / 24).toFixed(1) + " days"}</b><span>${ts(c.start)} → ${ts(c.end).slice(5)}</span></div>
      </div>
      ${truth}
      <div class="cd-grid">
        <div><h3>Money flow</h3><div class="flow-wrap"><svg id="flowSvg"></svg></div>
          <div class="legend"><span><i style="background:#f87171"></i>high risk</span><span><i style="background:#f2a541"></i>medium</span><span><i style="background:#4a5266"></i>low / none</span><span>arrow width = amount · drag nodes</span></div></div>
        <div><h3>Why these accounts were flagged</h3><div class="why">${c.accounts.filter((a) => c.account_reasons[a].length).map((a) => {
          const s = c.account_scores[a];
          return `<div class="why-row"><div class="why-top"><code>${esc(a)}</code>${riskBadge(s)}<div class="rbar"><i style="width:${s}%;background:${s >= 75 ? "#f87171" : s >= 50 ? "#f2a541" : "#5c6478"}"></i></div></div>
            <ul>${c.account_reasons[a].map((x) => `<li><span class="w">+${x.weight}</span>${esc(x.text)}</li>`).join("")}</ul></div>`;
        }).join("")}</div></div>
      </div>
      <h3>Money trail</h3>
      <div class="table-wrap trail"><table><thead><tr><th class="l">Time (UTC)</th><th class="l">From</th><th class="l">To</th><th>Amount</th><th>vs previous into sender</th>${tr ? "<th class=\"l\">Label</th>" : ""}</tr></thead><tbody>
      ${trailRows(c, !!tr)}</tbody></table></div>`;
    $("#caseMd").addEventListener("click", () => download(`${c.id}-report.md`, caseMarkdown(c), "text/markdown"));
    $("#caseCsv").addEventListener("click", () => download(`${c.id}-transfers.csv`, caseCsv(c), "text/csv"));
    drawFlow(c);
  }

  function trailRows(c, labelled) {
    const lastInto = new Map();
    return c.tx_index.map((i) => {
      const x = state.T[i];
      const prev = lastInto.get(x.src);
      lastInto.set(x.dst, x.amount);
      const kept = prev ? `${Math.round((x.amount / prev) * 100)}%` : "";
      return `<tr><td class="l mono">${ts(x.t)}</td><td class="l"><code>${esc(x.src)}</code></td><td class="l"><code>${esc(x.dst)}</code></td>
        <td>${money(x.amount)}</td><td class="muted">${kept}</td>${labelled ? `<td class="l">${x.label ? '<span class="down">laundering</span>' : '<span class="muted">normal</span>'}</td>` : ""}</tr>`;
    }).join("");
  }

  function drawFlow(c) {
    const svg = d3.select("#flowSvg");
    const W = svg.node().clientWidth || 520, H = 400;
    svg.attr("viewBox", `0 0 ${W} ${H}`).selectAll("*").remove();
    const agg = new Map();
    c.tx_index.forEach((i) => {
      const x = state.T[i], k = x.src + "\u0000" + x.dst;
      const e = agg.get(k) || { source: x.src, target: x.dst, amount: 0, n: 0 };
      e.amount += x.amount; e.n++; agg.set(k, e);
    });
    const links = [...agg.values()];
    const vol = new Map();
    links.forEach((l) => { vol.set(l.source, (vol.get(l.source) || 0) + l.amount); vol.set(l.target, (vol.get(l.target) || 0) + l.amount); });
    const nodes = c.accounts.map((a) => ({ id: a, score: c.account_scores[a] || 0, vol: vol.get(a) || 0 }));
    const maxAmt = Math.max(...links.map((l) => l.amount)), maxVol = Math.max(...nodes.map((n) => n.vol));
    const col = (s) => (s >= 75 ? "#f87171" : s >= 50 ? "#f2a541" : "#4a5266");
    const rad = (n) => 7 + 11 * Math.sqrt(n.vol / maxVol);
    const defs = svg.append("defs");
    defs.append("marker").attr("id", "arr").attr("viewBox", "0 0 10 10").attr("refX", 9).attr("refY", 5).attr("markerUnits", "userSpaceOnUse")
      .attr("markerWidth", 10).attr("markerHeight", 10).attr("orient", "auto").append("path").attr("d", "M0,0L10,5L0,10z").attr("fill", "#aab4cc");
    const byId = new Map(nodes.map((n) => [n.id, n]));
    links.forEach((l) => { l.source = byId.get(l.source); l.target = byId.get(l.target); });
    if (c.typologies.length === 1 && c.typologies[0] === "cycle") {
      // ring in the order money travels
      const order = [];
      c.tx_index.forEach((i) => { const x = state.T[i]; [x.src, x.dst].forEach((a) => { if (!order.includes(a)) order.push(a); }); });
      const R = Math.min(W, H) / 2 - 50;
      order.forEach((a, k) => { const n = byId.get(a), ang = -Math.PI / 2 + (2 * Math.PI * k) / order.length; n.x = W / 2 + R * Math.cos(ang); n.y = H / 2 + R * Math.sin(ang); });
    } else if (nodes.length <= 40) {
      // left-to-right flow: column = how many hops money took to first reach the account
      const rank = new Map();
      c.tx_index.forEach((i) => {
        const x = state.T[i];
        if (!rank.has(x.src)) rank.set(x.src, 0);
        if (!rank.has(x.dst)) rank.set(x.dst, rank.get(x.src) + 1);
      });
      const cols = new Map();
      nodes.forEach((n) => { const r = rank.get(n.id) || 0; if (!cols.has(r)) cols.set(r, []); cols.get(r).push(n); });
      const nCols = Math.max(...cols.keys()) + 1;
      for (const [r, list] of cols) {
        list.sort((a, b) => b.vol - a.vol);
        list.forEach((n, k) => {
          n.x = nCols === 1 ? W / 2 : 50 + ((W - 100) * r) / (nCols - 1);
          n.y = list.length === 1 ? H / 2 : 36 + ((H - 72) * k) / (list.length - 1);
        });
      }
    } else {
      const sim = d3.forceSimulation(nodes)
        .force("link", d3.forceLink(links).distance(60).strength(0.6))
        .force("charge", d3.forceManyBody().strength(-300))
        .force("center", d3.forceCenter(W / 2, H / 2))
        .force("collide", d3.forceCollide((d) => rad(d) + 10)).stop();
      for (let i = 0; i < 300; i++) sim.tick();
      nodes.forEach((n) => { n.x = Math.max(30, Math.min(W - 30, n.x)); n.y = Math.max(24, Math.min(H - 24, n.y)); });
    }
    const link = svg.append("g").selectAll("path").data(links).join("path")
      .attr("fill", "none").attr("stroke", "#8d98b3").attr("stroke-opacity", 0.75)
      .attr("stroke-width", (d) => 1.2 + 3.5 * (d.amount / maxAmt)).attr("marker-end", "url(#arr)");
    link.append("title").text((d) => `${d.source.id} → ${d.target.id}: ${money(d.amount)}${d.n > 1 ? " in " + d.n + " transfers" : ""}`);
    const elabel = svg.append("g").selectAll("text").data(links).join("text")
      .attr("class", "elabel").attr("text-anchor", "middle").text((d) => short(d.amount));
    const node = svg.append("g").selectAll("g").data(nodes).join("g").attr("class", "fnode").style("cursor", "grab")
      .call(d3.drag().on("drag", (ev, d) => { d.x = ev.x; d.y = ev.y; update(); }));
    node.append("circle").attr("r", rad).attr("fill", (d) => col(d.score)).attr("stroke", "#0b0e14").attr("stroke-width", 2);
    node.append("text").attr("class", "nlabel").attr("text-anchor", "middle").attr("dy", (d) => -rad(d) - 5).text((d) => d.id);
    node.append("title").text((d) => `${d.id}\nrisk ${Math.round(d.score)}\n` + (c.account_reasons[d.id] || []).map((r) => "• " + r.text).join("\n"));
    function update() {
      link.attr("d", (d) => {
        const dx = d.target.x - d.source.x, dy = d.target.y - d.source.y, L = Math.hypot(dx, dy) || 1;
        const rT = rad(d.target) + 3, curve = agg.has(d.target.id + "\u0000" + d.source.id) ? 0.2 : (Math.abs(dy) < 2 && Math.abs(dx) > 200 ? 0.15 : 0.04);
        const tx = d.target.x - (dx / L) * rT, ty = d.target.y - (dy / L) * rT;
        const mx = (d.source.x + tx) / 2 - dy * curve, my = (d.source.y + ty) / 2 + dx * curve;
        d._mx = mx; d._my = my;
        return `M${d.source.x},${d.source.y} Q${mx},${my} ${tx},${ty}`;
      });
      elabel.attr("x", (d) => d._mx).attr("y", (d) => d._my - 4);
      node.attr("transform", (d) => `translate(${d.x},${d.y})`);
    }
    update();
  }

  /* ------------------------------------------------------- accounts */
  function renderAccounts() {
    const r = state.result;
    const thr = r.params.risk_threshold;
    const q = $("#acctSearch").value.trim().toLowerCase();
    const flagged = r.accounts.filter((a) => a.score >= thr);
    const list = flagged.filter((a) => !q || a.account.toLowerCase().includes(q)).slice(0, 600);
    $("#acctCount").textContent = `Flagged accounts (${flagged.length})`;
    $("#acctTable").innerHTML = `<thead><tr><th class="l">Account</th><th class="l">Risk</th><th class="l">Evidence</th><th>Money in</th><th>Money out</th><th>Transfers</th><th class="l">Case</th></tr></thead><tbody>` +
      list.map((a) => {
        const cid = state.caseOfAccount.get(a.account);
        return `<tr><td class="l"><code>${esc(a.account)}</code></td>
          <td class="l"><div class="rcell">${riskBadge(a.score)}<div class="rbar"><i style="width:${a.score}%;background:${a.score >= 75 ? "#f87171" : "#f2a541"}"></i></div></div></td>
          <td class="l">${a.reasons.map((x) => `<span class="rchip" title="${esc(x.text)}">${REASON_LABEL[x.key]}</span>`).join("")}</td>
          <td>${money(a.in_volume)}</td><td>${money(a.out_volume)}</td><td>${a.transactions}</td>
          <td class="l">${cid ? `<a href="#" data-case="${cid}">${cid}</a>` : "-"}</td></tr>`;
      }).join("") + "</tbody>";
    $$("#acctTable a[data-case]").forEach((el) => el.addEventListener("click", (e) => { e.preventDefault(); openCase(el.dataset.case); }));
  }

  /* -------------------------------------------------------- exports */
  function download(name, content, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const csvCell = (v) => (/[,"\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const csv = (rows) => rows.map((r) => r.map(csvCell).join(",")).join("\n");

  function caseMarkdown(c) {
    const lines = [`## ${c.id} · risk ${Math.round(c.risk)} · ${c.typologies.map((t) => F.TYPOLOGY_NAMES[t]).join(", ")}`, "",
      `${c.accounts.length} accounts · ${c.tx_index.length} transactions · ${money(c.total_amount)} moved · ${ts(c.start)} → ${ts(c.end)}`, "", "**Accounts**", ""];
    c.accounts.forEach((a) => { const rs = c.account_reasons[a]; if (rs.length) lines.push(`- \`${a}\` (risk ${Math.round(c.account_scores[a])}): ${rs.map((x) => x.text).join("; ")}`); });
    lines.push("", "**Money trail**", "", "| time (UTC) | from | to | amount |", "|---|---|---|---:|");
    c.tx_index.forEach((i) => { const x = state.T[i]; lines.push(`| ${ts(x.t)} | \`${x.src}\` | \`${x.dst}\` | ${money(x.amount)} |`); });
    return lines.join("\n") + "\n";
  }

  function fullReport() {
    const r = state.result, s = r.stats, p = r.params;
    const lines = ["# Triad: money-laundering ring report", "", `- Dataset: ${state.name}`, `- Period: ${ts(s.start)} to ${ts(s.end)} UTC`,
      `- ${fmt(s.transactions)} transactions · ${fmt(s.accounts)} accounts · volume ${money(s.volume)}`,
      `- **${s.cases} cases**, **${s.flagged_accounts} accounts** at risk ≥ ${p.risk_threshold}, flagged volume ${money(s.flagged_volume)}`, ""];
    if (r.metrics) {
      const m = r.metrics;
      lines.push("## Accuracy against ground-truth labels", "", "| level | precision | recall | F1 |", "|---|---|---|---|",
        `| accounts | ${pct(m.accounts.precision)} | ${pct(m.accounts.recall)} | ${pct(m.accounts.f1)} |`,
        `| transactions | ${pct(m.transactions.precision)} | ${pct(m.transactions.recall)} | ${pct(m.transactions.f1)} |`, "",
        `Rings detected: ${m.rings.detected} / ${m.rings.total}`, "");
    }
    r.cases.forEach((c) => lines.push(caseMarkdown(c)));
    return lines.join("\n");
  }

  function caseCsv(c) {
    return csv([["tx_id", "timestamp_utc", "from", "to", "amount"], ...c.tx_index.map((i) => { const x = state.T[i]; return [x.id, ts(x.t), x.src, x.dst, x.amount.toFixed(2)]; })]);
  }

  /* ----------------------------------------------------- method tab */
  function typologyDiagrams() {
    const P = {
      cycle: { n: [[60, 14], [18, 76], [102, 76]], e: [[0, 1], [1, 2], [2, 0]] },
      fan_out: { n: [[22, 46], [100, 8], [104, 30], [106, 52], [104, 74], [100, 94]], e: [[0, 1], [0, 2], [0, 3], [0, 4], [0, 5]] },
      fan_in: { n: [[98, 46], [20, 8], [16, 30], [14, 52], [16, 74], [20, 94]], e: [[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]] },
      scatter_gather: { n: [[12, 50], [60, 14], [60, 50], [60, 86], [108, 50]], e: [[0, 1], [0, 2], [0, 3], [1, 4], [2, 4], [3, 4]] },
      layering_chain: { n: [[10, 74], [36, 50], [62, 74], [88, 50], [112, 74]], e: [[0, 1], [1, 2], [2, 3], [3, 4]] },
    };
    const desc = {
      cycle: "Money leaves an account and comes back through 2–4 others, each hop within hours, keeping 85–100%. Makes dirty money look like legitimate income. Static motif: 030C.",
      fan_out: "One account splits money across many fresh accounts with near-identical amounts, often just under the reporting threshold (“smurfing”). Static motif: 021D out-star.",
      fan_in: "Many accounts pay near-identical amounts into one collector within a day or two. Recurring payers (rent, payroll) are excluded. Static motif: 021U in-star.",
      scatter_gather: "A source splits money across mules who each forward it to the same collector: an out-star and an in-star joined through the mules.",
      layering_chain: "Money hops through a chain of pass-through accounts to put distance between source and destination. 4+ hops = strong evidence; 3 hops = weaker evidence that needs corroboration.",
    };
    $("#typGrid").innerHTML = TYP_ORDER.map((t) => {
      const d = P[t], col = TYP_COLOR[t];
      const lines = d.e.map(([a, b]) => {
        const [x1, y1] = d.n[a], [x2, y2] = d.n[b], dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy);
        return `<line x1="${x1 + dx / L * 7}" y1="${y1 + dy / L * 7}" x2="${x2 - dx / L * 9}" y2="${y2 - dy / L * 9}" stroke="${col}" stroke-width="2" marker-end="url(#a-${t})"/>`;
      }).join("");
      return `<div class="typ"><svg viewBox="0 0 120 100"><defs><marker id="a-${t}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0L10,5L0,10z" fill="${col}"/></marker></defs>
        ${lines}${d.n.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="6" fill="#e7eaf0"/>`).join("")}</svg>
        <div><h4 style="color:${col}">${F.TYPOLOGY_NAMES[t]}</h4><p>${desc[t]}</p></div></div>`;
    }).join("");
  }

  /* --------------------------------------------------------- wiring */
  function switchTab(name) {
    $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
    if (name === "cases" && state.result) setTimeout(() => { const c = state.result.cases.find((x) => x.id === state.selected); if (c) drawFlow(c); }, 20);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function init() {
    $("#repoLink").href = REPO_URL;
    $("#footRepo").innerHTML = `<a href="${REPO_URL}" target="_blank" rel="noopener">${REPO_URL.replace("https://", "")}</a>`;
    $$(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));
    $("#caseType").innerHTML += TYP_ORDER.map((t) => `<option value="${t}">${F.TYPOLOGY_NAMES[t]}</option>`).join("");
    ["#pWindow", "#pHop", "#pRatio", "#pFan", "#pThr"].forEach((id) => $(id).addEventListener("input", syncLabels));
    ["#pWindow", "#pHop", "#pRatio", "#pFan", "#pThr", "#pMin", "#pStruct"].forEach((id) => $(id).addEventListener("change", run));
    $("#runBtn").addEventListener("click", run);
    $("#resetBtn").addEventListener("click", () => {
      const d = F.DEFAULTS;
      $("#pWindow").value = d.window_hours; $("#pHop").value = d.hop_hours; $("#pRatio").value = d.ratio_lo; $("#pFan").value = d.fan_min;
      $("#pMin").value = d.min_amount; $("#pStruct").value = d.structuring_threshold; $("#pThr").value = d.risk_threshold;
      syncLabels(); run();
    });
    $("#caseSearch").addEventListener("input", renderCaseList);
    $("#caseType").addEventListener("change", renderCaseList);
    $("#acctSearch").addEventListener("input", renderAccounts);
    $("#mdBtn").addEventListener("click", () => state.result && download("triad-report.md", fullReport(), "text/markdown"));
    $("#casesCsvBtn").addEventListener("click", () => state.result && download("triad-cases.csv", csv([["case", "risk", "typologies", "accounts", "transfers", "total_amount", "start_utc", "end_utc"],
      ...state.result.cases.map((c) => [c.id, c.risk, c.typologies.join(";"), c.accounts.join(";"), c.tx_index.length, c.total_amount.toFixed(2), ts(c.start), ts(c.end)])]), "text/csv"));
    $("#acctCsvBtn").addEventListener("click", () => state.result && download("triad-accounts.csv", csv([["account", "risk", "reasons", "in_volume", "out_volume", "transactions", "case"],
      ...state.result.accounts.filter((a) => a.score >= state.result.params.risk_threshold).map((a) => [a.account, a.score, a.reasons.map((x) => x.text).join(" | "), a.in_volume.toFixed(2), a.out_volume.toFixed(2), a.transactions, state.caseOfAccount.get(a.account) || ""])]), "text/csv"));
    $("#dsSel").addEventListener("change", (e) => {
      const up = e.target.value === "upload";
      $("#uploadBox").classList.toggle("hidden", !up);
      if (!up) { $("#colMap").classList.add("hidden"); loadDemo(); }
    });
    $("#csvFile").addEventListener("change", () => {
      const f = $("#csvFile").files[0];
      if (!f) return;
      if (f.size > 80e6) { $("#dataInfo").innerHTML = `<span class="down">File is larger than 80 MB; use the Python CLI for big files.</span>`; return; }
      const fr = new FileReader();
      fr.onload = () => setData(fr.result, f.name, true);
      fr.readAsText(f);
    });
    window.addEventListener("resize", () => { const c = state.result && state.result.cases.find((x) => x.id === state.selected); if (c && $("#view-cases").classList.contains("active")) drawFlow(c); });
    syncLabels();
    typologyDiagrams();
    loadDemo();
  }

  init();
})();
