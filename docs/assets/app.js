/* Triad · Motif Explorer. Author: Ahmad Basit. MIT License. */
(function () {
  "use strict";

  const REPO_URL = "https://github.com/suabasit/Triad";
  const E = window.MotifEngine;
  const $ = (s) => document.querySelector(s);
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const fix = (n, d = 2) => (n === null || n === undefined || Number.isNaN(n) ? "n/a" : Number(n).toFixed(d));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const COL = { a: "#6c8cff", b: "#f2a541", up: "#34d399", down: "#f87171", muted: "#8b93a7", grid: "#222a39", text: "#e7eaf0" };
  const MAX_UPLOAD_EDGES = 300000;

  const state = {
    dataset: null,     // { name, kind, ids, flat, labels: Map|null, groups: [...], byKey: Map }
    results: [],       // analysis results (A, B)
    charts: {},
    worker: null,
    jobId: 0,
    running: false,
  };

  /* ===================================================================
   * Data loading
   * =================================================================*/
  function makeDataset({ name, kind, ids, flat, labels, groupWord }) {
    const groups = [];
    if (labels && labels.size) {
      const members = new Map();
      for (const id of ids) {
        const g = labels.get(id);
        if (g === undefined || g === -1) continue;
        if (!members.has(g)) members.set(g, []);
        members.get(g).push(id);
      }
      const internal = new Map([...members.keys()].map((g) => [g, 0]));
      for (let i = 0; i < flat.length; i += 2) {
        const gu = labels.get(flat[i]), gv = labels.get(flat[i + 1]);
        if (gu !== undefined && gu === gv && internal.has(gu)) internal.set(gu, internal.get(gu) + 1);
      }
      for (const [g, nodes] of members) {
        groups.push({ key: "g:" + g, group: g, label: `${groupWord} ${g}`, nodes, size: nodes.length, internal: internal.get(g) });
      }
      groups.sort((x, y) => y.internal - x.internal || String(x.group).localeCompare(String(y.group), undefined, { numeric: true }));
    }
    const ds = { name, kind, ids, flat, labels, groups, groupWord };
    ds.byKey = new Map(groups.map((g) => [g.key, g]));
    return ds;
  }

  async function loadBuiltin() {
    const res = await fetch("data/email-eu-core.json");
    const d = await res.json();
    const ids = Array.from({ length: d.n }, (_, i) => i);
    const labels = new Map();
    d.labels.forEach((g, i) => { if (g >= 0) labels.set(i, g); });
    return makeDataset({ name: "Email network (EU research institution)", kind: "builtin", ids, flat: d.edges, labels, groupWord: "Dept" });
  }

  function datasetFromText(edgeText, labelText, name) {
    const { edges, stats } = E.parseEdgeText(edgeText);
    if (!edges.length) throw new Error("No edges found. Expected one 'source target' pair per line.");
    if (edges.length > MAX_UPLOAD_EDGES) throw new Error(`That network has ${fmt(edges.length)} edges; the browser version supports up to ${fmt(MAX_UPLOAD_EDGES)}. Use the Python CLI for larger graphs.`);
    const flat = [];
    const idSet = new Set();
    for (const [u, v] of edges) { flat.push(u, v); idSet.add(u); idSet.add(v); }
    const labels = labelText ? E.parseLabelText(labelText) : null;
    const ids = [...idSet];
    const ds = makeDataset({ name, kind: "upload", ids, flat, labels, groupWord: "Group" });
    ds.parseStats = stats;
    return ds;
  }

  function networkOptions(ds) {
    const opts = ds.groups
      .filter((g) => g.size >= 3 && g.internal >= 2)
      .map((g) => ({ value: g.key, text: `${g.label}  ·  ${g.size} nodes, ${fmt(g.internal)} edges` }));
    opts.push({ value: "all", text: `Entire network  ·  ${fmt(ds.ids.length)} nodes, ${fmt(ds.flat.length / 2)} edges` });
    return opts;
  }

  function resolveNetwork(key) {
    const ds = state.dataset;
    if (!key || key === "none") return null;
    if (key === "all") return { key, label: "Entire network", nodes: ds.ids, edges: ds.flat };
    const g = ds.byKey.get(key);
    return g ? { key, label: g.label, nodes: g.nodes, edges: ds.flat } : null;
  }

  function fillSelectors(prefA, prefB) {
    const opts = networkOptions(state.dataset);
    const selA = $("#selA"), selB = $("#selB");
    selA.innerHTML = opts.map((o) => `<option value="${esc(o.value)}">${esc(o.text)}</option>`).join("");
    selB.innerHTML = `<option value="none">None (analyse A only)</option>` + opts.map((o) => `<option value="${esc(o.value)}">${esc(o.text)}</option>`).join("");
    const has = (v) => opts.some((o) => o.value === v);
    selA.value = has(prefA) ? prefA : opts[0].value;
    selB.value = prefB === "none" ? "none" : has(prefB) ? prefB : (opts.length > 2 ? opts[Math.min(1, opts.length - 2)].value : "none");
    const ds = state.dataset;
    $("#dataInfo").innerHTML = `<b>${fmt(ds.ids.length)}</b> nodes · <b>${fmt(ds.flat.length / 2)}</b> edges` +
      (ds.groups.length ? ` · <b>${ds.groups.length}</b> groups` : " · no groups (whole-network analysis)") +
      (ds.parseStats && (ds.parseStats.selfLoops || ds.parseStats.duplicates)
        ? `<br>Removed ${fmt(ds.parseStats.selfLoops)} self-loops and ${fmt(ds.parseStats.duplicates)} duplicate edges.` : "");
    $("#fpRun").disabled = ds.groups.length < 2;
    updateWarning();
  }

  /* ===================================================================
   * Running analyses (in a Web Worker when possible)
   * =================================================================*/
  function params() {
    return {
      nRandom: +$("#nRandom").value,
      swapMultiplier: +$("#swaps").value,
      threshold: +$("#thr").value,
      seed: Math.max(0, parseInt($("#seed").value, 10) || 0),
    };
  }

  function getWorker() {
    if (state.worker !== null) return state.worker;
    try { state.worker = new Worker("assets/worker.js"); }
    catch (e) { state.worker = false; }
    return state.worker;
  }

  function runJobs(jobs, opts, onProgress) {
    const w = getWorker();
    if (!w) {
      // Fallback (e.g. opened from file://): compute on the main thread.
      return new Promise((resolve) => setTimeout(() => {
        resolve(jobs.map((job) => {
          const r = E.analyze(E.buildGraph(job.nodes, job.edges), opts);
          r.label = job.label; r.key = job.key;
          return r;
        }));
      }, 30));
    }
    const id = ++state.jobId;
    return new Promise((resolve, reject) => {
      const handler = (ev) => {
        const m = ev.data;
        if (m.id !== id) return;
        if (m.type === "progress") onProgress && onProgress(m);
        else if (m.type === "done") { w.removeEventListener("message", handler); resolve(m.results); }
        else if (m.type === "error") { w.removeEventListener("message", handler); reject(new Error(m.message)); }
      };
      w.addEventListener("message", handler);
      w.onerror = (e) => { state.worker = false; reject(e); };
      w.postMessage({ id, type: "analyze", jobs, opts });
    });
  }

  function setProgress(el, frac, text) {
    el.classList.remove("hidden");
    el.querySelector(".bar").style.width = `${Math.round(frac * 100)}%`;
    el.querySelector(".ptext").textContent = text;
  }

  function estimateSeconds(keys) {
    const p = params();
    let work = 0;
    for (const key of keys) {
      const net = resolveNetwork(key);
      if (!net) continue;
      const g = E.buildGraph(net.nodes, net.edges);
      work += E.workEstimate(g.k, g.src, g.dst) * (p.nRandom + 1) + g.src.length * p.swapMultiplier * p.nRandom * 3;
    }
    return work * 1.8e-7;
  }

  function updateWarning() {
    const keys = [$("#selA").value, $("#selB").value].filter((k) => k && k !== "none");
    const s = estimateSeconds(keys);
    const warn = $("#warn");
    if (s > 6) {
      warn.textContent = `Heads-up: this run will take roughly ${Math.round(s)} s. Lower “Random networks” for a quicker look.`;
      warn.classList.remove("hidden");
    } else warn.classList.add("hidden");
  }

  async function run() {
    if (state.running) return;
    const keys = [$("#selA").value, $("#selB").value].filter((k, i) => k && k !== "none" && (i === 0 || k !== $("#selA").value));
    const jobs = keys.map(resolveNetwork).filter(Boolean).map((n) => ({ key: n.key, label: n.label, nodes: n.nodes, edges: n.edges }));
    if (!jobs.length) return;
    const opts = params();
    state.running = true;
    const btn = $("#runBtn");
    btn.disabled = true; btn.textContent = "Analysing…";
    const prog = $("#progress");
    const t0 = performance.now();
    setProgress(prog, 0, "Counting triads…");
    try {
      const results = await runJobs(jobs, opts, (m) => {
        const frac = (m.job + m.done / m.total) / m.jobs;
        setProgress(prog, frac, `${m.label}: random network ${m.done}/${m.total}`);
      });
      state.results = results;
      state.lastRunMs = performance.now() - t0;
      renderResults();
      writeHash();
      if ($("#view-network").classList.contains("active")) initNetworkView();
      else state.netDirty = true;
    } catch (err) {
      alert("Analysis failed: " + err.message);
    } finally {
      state.running = false;
      btn.disabled = false; btn.textContent = "Run analysis";
      setTimeout(() => prog.classList.add("hidden"), 400);
    }
  }

  /* ===================================================================
   * Rendering: results
   * =================================================================*/
  const netColor = (i) => (i === 0 ? COL.a : COL.b);

  function renderResults() {
    const R = state.results;
    // summary cards
    $("#summaryCards").innerHTML = R.map((r, i) => {
      const s = r.summary;
      return `<div class="card ${i ? "b" : ""}">
        <h4><i class="dot ${i ? "b" : "a"}"></i>${esc(r.label)}</h4>
        <div class="stats">
          <div class="stat"><div class="v">${fmt(s.nodes)}</div><div class="k">nodes</div></div>
          <div class="stat"><div class="v">${fmt(s.edges)}</div><div class="k">edges</div></div>
          <div class="stat"><div class="v">${fmt(s.triads)}</div><div class="k">triads</div></div>
          <div class="stat"><div class="v">${(s.density * 100).toFixed(1)}%</div><div class="k">density</div></div>
          <div class="stat"><div class="v">${(s.reciprocity * 100).toFixed(0)}%</div><div class="k">reciprocated</div></div>
          <div class="stat"><div class="v">${r.classes.filter((c) => c.verdict === "motif").length} / ${r.classes.filter((c) => c.verdict === "anti-motif").length}</div><div class="k">motifs / anti</div></div>
        </div></div>`;
    }).join("");

    renderInsights();
    renderZChart();
    renderSPChart();
    renderGallery();
    renderTable();
    const p = R[0].params;
    $("#runMeta").textContent = `${p.nRandom} random networks per group · ${p.swapMultiplier} × |E| swap attempts · seed ${p.seed} · ` +
      `swap acceptance ${R.map((r) => (r.acceptanceRate * 100).toFixed(0) + "%").join(" / ")} · computed in ${(state.lastRunMs / 1000).toFixed(1)} s`;
  }

  function renderInsights() {
    const R = state.results;
    const items = [];
    const thr = R[0].params.threshold;
    for (const r of R) {
      const zs = r.classes.filter((c) => c.z !== null);
      if (!zs.length) continue;
      const top = zs.reduce((a, b) => (b.z > a.z ? b : a));
      const bot = zs.reduce((a, b) => (b.z < a.z ? b : a));
      if (top.z > thr) {
        const ratio = top.mean > 0 ? (top.real / top.mean).toFixed(1) + "×" : "far more than";
        items.push(["up", `In <b>${esc(r.label)}</b>, the strongest motif is <b>${top.name}</b> (${top.man}): ${fmt(top.real)} occurrences vs ${fmt(Math.round(top.mean))} expected by chance (${ratio}, Z = ${fix(top.z)}).`]);
      }
      if (bot.z < -thr) {
        items.push(["down", `<b>${esc(r.label)}</b> avoids <b>${bot.name}</b> (${bot.man}): only ${fmt(bot.real)} vs ${fmt(Math.round(bot.mean))} expected (Z = ${fix(bot.z)}).`]);
      }
      if (top.z <= thr && bot.z >= -thr) {
        items.push(["", `No pattern in <b>${esc(r.label)}</b> crosses |Z| > ${thr}: at this level its wiring looks close to random.`]);
      }
    }
    if (R.length === 2) {
      const [a, b] = R;
      const sa = a.classes.map((c) => c.sp), sb = b.classes.map((c) => c.sp);
      const r = pearson(sa, sb);
      const shared = a.classes.filter((c, i) => c.verdict === "motif" && b.classes[i].verdict === "motif").map((c) => c.name);
      const opposite = a.classes.filter((c, i) => c.verdict !== "neutral" && b.classes[i].verdict !== "neutral" && c.verdict !== b.classes[i].verdict).map((c) => c.name);
      let text = `Significance profiles of the two networks correlate at <b>r = ${fix(r)}</b>: ` +
        (r > 0.7 ? "they organise communication in a very similar way." : r > 0.3 ? "partly similar structure." : "their structures are quite different.");
      if (shared.length) text += ` Shared motifs: ${shared.join(", ")}.`;
      if (opposite.length) text += ` Opposite behaviour on: ${opposite.join(", ")}.`;
      items.push(["cmp", text]);
    }
    $("#insights").innerHTML = items.map(([c, t]) => `<li class="${c}">${t}</li>`).join("");
  }

  function pearson(x, y) {
    const n = x.length, mx = x.reduce((a, b) => a + b, 0) / n, my = y.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sx = 0, sy = 0;
    for (let i = 0; i < n; i++) { sxy += (x[i] - mx) * (y[i] - my); sx += (x[i] - mx) ** 2; sy += (y[i] - my) ** 2; }
    return sx && sy ? sxy / Math.sqrt(sx * sy) : 0;
  }

  const bgPlugin = {
    id: "bg",
    beforeDraw(chart, _a, opts) {
      if (!opts.color) return;
      const { ctx } = chart;
      ctx.save(); ctx.fillStyle = opts.color; ctx.fillRect(0, 0, chart.width, chart.height); ctx.restore();
    },
  };
  const thresholdPlugin = {
    id: "thr",
    afterDatasetsDraw(chart, _a, opts) {
      if (!opts.value) return;
      const { ctx, chartArea: a, scales: { y } } = chart;
      [[opts.value, COL.up], [-opts.value, COL.down]].forEach(([v, col]) => {
        const py = y.getPixelForValue(v);
        if (py < a.top || py > a.bottom) return;
        ctx.save(); ctx.strokeStyle = col; ctx.globalAlpha = 0.85; ctx.setLineDash([6, 5]); ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(a.left, py); ctx.lineTo(a.right, py); ctx.stroke(); ctx.restore();
      });
    },
  };

  function chartDefaults() {
    Chart.defaults.color = COL.muted;
    Chart.defaults.font.family = "Inter, system-ui, sans-serif";
    Chart.defaults.font.size = 12;
    Chart.defaults.borderColor = COL.grid;
  }

  function labels13() { return E.CLASSES.map((c) => [c.man, c.name]); }

  function renderZChart() {
    const R = state.results;
    state.charts.z && state.charts.z.destroy();
    state.charts.z = new Chart($("#zChart"), {
      type: "bar",
      data: {
        labels: E.CLASSES.map((c) => c.man),
        datasets: R.map((r, i) => ({
          label: r.label,
          data: r.classes.map((c) => (c.z === null ? 0 : c.z)),
          backgroundColor: netColor(i), borderRadius: 4, barPercentage: 0.85, categoryPercentage: 0.75,
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 350 },
        plugins: {
          bg: { color: "#121722" },
          thr: { value: R[0].params.threshold },
          legend: { labels: { usePointStyle: true, boxWidth: 8 } },
          tooltip: {
            callbacks: {
              title: (it) => { const c = E.CLASSES[it[0].dataIndex]; return `${c.man} · ${c.name}`; },
              label: (it) => {
                const c = R[it.datasetIndex].classes[it.dataIndex];
                return `${R[it.datasetIndex].label}: Z = ${fix(c.z)}  (real ${fmt(c.real)} vs ${fix(c.mean, 1)} ± ${fix(c.std, 1)})`;
              },
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { family: "JetBrains Mono, ui-monospace, Menlo, Consolas, monospace", size: 11 } } },
          y: { title: { display: true, text: "Z-score" }, grid: { color: COL.grid } },
        },
        onClick: (_e, els) => { if (els.length) openInNetwork(els[0].datasetIndex, els[0].index + 1); },
      },
      plugins: [bgPlugin, thresholdPlugin],
    });
  }

  function renderSPChart() {
    const R = state.results;
    state.charts.sp && state.charts.sp.destroy();
    state.charts.sp = new Chart($("#spChart"), {
      type: "line",
      data: {
        labels: E.CLASSES.map((c) => c.man),
        datasets: R.map((r, i) => ({
          label: r.label, data: r.classes.map((c) => c.sp),
          borderColor: netColor(i), backgroundColor: netColor(i), pointRadius: 4, tension: 0.25, borderWidth: 2.5,
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 350 },
        plugins: { legend: { labels: { usePointStyle: true, boxWidth: 8 } } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { family: "JetBrains Mono, ui-monospace, Menlo, Consolas, monospace", size: 11 } } },
          y: { min: -1, max: 1, title: { display: true, text: "SP" }, grid: { color: COL.grid } },
        },
      },
    });
  }

  /* Small SVG drawing of a triad class */
  function glyph(cls, color = "#c9cfdb") {
    const P = [[32, 9], [9, 49], [55, 49]];
    const present = new Set(cls.edges.map(([i, j]) => i * 3 + j));
    const id = "m" + cls.id + Math.random().toString(36).slice(2, 6);
    let lines = "";
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) {
      const f = present.has(i * 3 + j), b = present.has(j * 3 + i);
      if (!f && !b) continue;
      const [x1, y1] = P[i], [x2, y2] = P[j];
      const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy), r = 8.5;
      const sx = x1 + dx / L * r, sy = y1 + dy / L * r, ex = x2 - dx / L * r, ey = y2 - dy / L * r;
      lines += `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${color}" stroke-width="2"
        ${f ? `marker-end="url(#${id})"` : ""} ${b ? `marker-start="url(#${id}s)"` : ""}/>`;
    }
    return `<svg class="glyph" viewBox="0 0 64 58">
      <defs>
        <marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>
        <marker id="${id}s" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="${color}"/></marker>
      </defs>${lines}
      ${P.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5.5" fill="#f2a541"/>`).join("")}</svg>`;
  }

  /* Histogram of the null distribution with the real value marked */
  function distSvg(c, color) {
    const W = 120, H = 22, vals = c.samples || [];
    if (!vals.length) return `<svg viewBox="0 0 ${W} ${H}"></svg>`;
    let lo = Math.min(c.real, ...vals), hi = Math.max(c.real, ...vals);
    if (hi === lo) { hi += 1; lo -= 1; }
    const B = 16, bins = new Array(B).fill(0);
    vals.forEach((v) => { bins[Math.min(B - 1, Math.floor((v - lo) / (hi - lo) * B))]++; });
    const mx = Math.max(...bins), bw = W / B;
    const bars = bins.map((n, i) => `<rect x="${i * bw + 0.5}" y="${H - (n / mx) * (H - 2)}" width="${bw - 1}" height="${(n / mx) * (H - 2)}" fill="${color}" opacity="0.45"/>`).join("");
    const rx = ((c.real - lo) / (hi - lo)) * W;
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}<line x1="${rx}" x2="${rx}" y1="0" y2="${H}" stroke="#fff" stroke-width="1.6"/></svg>`;
  }

  function renderGallery() {
    const R = state.results;
    $("#gallery").innerHTML = E.CLASSES.map((cls, k) => {
      const v0 = R[0].classes[k].verdict;
      const rows = R.map((r, i) => {
        const c = r.classes[k];
        return `<div class="zrow" title="Null distribution (bars) vs real count (white line)">
          <span class="lbl"><i class="dot ${i ? "b" : "a"}"></i></span>
          ${distSvg(c, netColor(i))}
          <span class="val">Z ${fix(c.z, 1)}</span><span class="badge ${c.verdict} mini" title="${c.verdict}">${c.verdict === "motif" ? "▲" : c.verdict === "anti-motif" ? "▼" : "·"}</span></div>`;
      }).join("");
      const badges = R.length === 1 ? `<span class="badge ${v0}">${v0}</span>` : "";
      return `<div class="motif" data-cls="${cls.id}">
        <div class="top">${glyph(cls)}<div><div class="t1">${cls.name}</div><div class="t2">#${cls.id} · ${cls.man}</div><div style="margin-top:4px">${badges}</div></div></div>
        <div class="desc">${cls.desc}</div>${rows}</div>`;
    }).join("");
    document.querySelectorAll(".motif").forEach((el) =>
      el.addEventListener("click", () => openInNetwork(0, +el.dataset.cls)));
  }

  function renderTable() {
    const R = state.results;
    let html = `<thead><tr><th class="l">#</th><th class="l">Pattern</th><th>Real</th><th>Random mean</th><th>Random σ</th><th>Z</th><th>SP</th><th>p (≥ real)</th><th>p (≤ real)</th><th class="l">Verdict</th></tr></thead><tbody>`;
    R.forEach((r, i) => {
      html += `<tr class="group"><td colspan="10"><i class="dot ${i ? "b" : "a"}"></i>${esc(r.label)}</td></tr>`;
      r.classes.forEach((c) => {
        html += `<tr><td class="l mono">${c.id}</td><td class="l">${c.name} <span class="muted mono">${c.man}</span></td>
          <td>${fmt(c.real)}</td><td>${fix(c.mean, 1)}</td><td>${fix(c.std, 1)}</td>
          <td class="${c.verdict === "motif" ? "up" : c.verdict === "anti-motif" ? "down" : ""}">${fix(c.z)}</td>
          <td>${fix(c.sp)}</td><td>${fix(c.pOver, 3)}</td><td>${fix(c.pUnder, 3)}</td>
          <td class="l"><span class="badge ${c.verdict}">${c.verdict}</span></td></tr>`;
      });
    });
    $("#resultTable").innerHTML = html + "</tbody>";
  }

  /* ===================================================================
   * Exports
   * =================================================================*/
  function download(name, content, type) {
    const blob = content instanceof Blob ? content : new Blob([content], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function exportCSV() {
    if (!state.results.length) return;
    const rows = [["network", "class", "man", "pattern", "real", "random_mean", "random_std", "z", "significance_profile", "p_over", "p_under", "verdict"]];
    state.results.forEach((r) => r.classes.forEach((c) => rows.push([r.label, c.id, c.man, c.name, c.real, c.mean.toFixed(4), c.std.toFixed(4), c.z === null ? "" : c.z.toFixed(4), c.sp.toFixed(4), c.pOver.toFixed(4), c.pUnder.toFixed(4), c.verdict])));
    download("triad-motifs.csv", rows.map((r) => r.map((v) => /[,"]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(",")).join("\n"), "text/csv");
  }

  function exportJSON() {
    if (!state.results.length) return;
    const out = { tool: "Triad", url: location.href, dataset: state.dataset.name, results: state.results.map((r) => ({ ...r, classes: r.classes.map(({ samples, ...c }) => c) })) };
    download("triad-motifs.json", JSON.stringify(out, null, 2), "application/json");
  }

  /* ===================================================================
   * Network view (canvas + d3-force)
   * =================================================================*/
  const net = { sim: null, nodes: [], links: [], transform: d3.zoomIdentity, hi: null, g: null, hover: null };

  function initNetworkView() {
    state.netDirty = false;
    const sel = $("#netWhich");
    const choices = state.results.length ? state.results.map((r) => ({ key: r.key, label: r.label }))
      : [resolveNetwork($("#selA").value)].filter(Boolean);
    const prev = sel.value;
    sel.innerHTML = choices.map((c) => `<option value="${esc(c.key)}">${esc(c.label)}</option>`).join("");
    if (choices.some((c) => c.key === prev)) sel.value = prev;
    const hl = $("#netHighlight");
    if (hl.options.length <= 1) hl.innerHTML += E.CLASSES.map((c) => `<option value="${c.id}">${c.man} · ${c.name}</option>`).join("");
    buildNetwork(sel.value);
  }

  function buildNetwork(key) {
    const n = resolveNetwork(key);
    if (!n) return;
    const g = E.buildGraph(n.nodes, n.edges);
    net.g = g; net.key = key;
    const indeg = new Int32Array(g.k), outdeg = new Int32Array(g.k);
    const keyset = new Set();
    for (let i = 0; i < g.src.length; i++) { outdeg[g.src[i]]++; indeg[g.dst[i]]++; keyset.add(g.src[i] * g.k + g.dst[i]); }
    const labels = state.dataset.labels;
    const groupColor = d3.scaleOrdinal([...d3.schemeTableau10, ...d3.schemeSet2]);
    const byGroup = key === "all" && labels && labels.size;
    net.nodes = Array.from({ length: g.k }, (_, i) => {
      const id = g.ids[i];
      const grp = labels ? labels.get(id) : undefined;
      return { i, id, grp, indeg: indeg[i], outdeg: outdeg[i], r: 2.2 + Math.sqrt(indeg[i] + outdeg[i]) * (g.k > 300 ? 0.35 : 0.8),
               color: byGroup && grp !== undefined ? groupColor(grp) : (state.results.findIndex((r) => r.key === key) === 1 ? COL.b : COL.a) };
    });
    net.links = [];
    for (let i = 0; i < g.src.length; i++) {
      const s = g.src[i], t = g.dst[i];
      const mutual = keyset.has(t * g.k + s);
      if (mutual && s > t) continue; // draw mutual pairs once
      net.links.push({ source: s, target: t, mutual });
    }
    net.hi = null;
    $("#netHighlight").value = "0";
    $("#netInfo").textContent = `${fmt(g.k)} nodes · ${fmt(g.src.length)} directed edges. Drag to pan, scroll to zoom, hover a node for details.`;
    $("#netLegend").innerHTML = `<span><i style="background:#8fa0c8"></i>mutual (both directions)</span><span><i style="background:#4a5266"></i>one-way</span>` +
      (byGroup ? `<span>Node colour = ${state.dataset.groupWord.toLowerCase()}</span>` : "") + `<span>Node size = degree</span>`;

    const canvas = $("#netCanvas");
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr; canvas.height = H * dpr;
    net.W = W; net.H = H; net.dpr = dpr;
    net.transform = d3.zoomIdentity;

    net.sim && net.sim.stop();
    const big = g.k > 300;
    net.sim = d3.forceSimulation(net.nodes)
      .force("link", d3.forceLink(net.links).distance(big ? 30 : 70).strength(big ? 0.03 : 0.08))
      .force("charge", d3.forceManyBody().strength(big ? -30 : -260).distanceMax(big ? 300 : 600))
      .force("x", d3.forceX(W / 2).strength(big ? 0.05 : 0.03))
      .force("y", d3.forceY(H / 2).strength(big ? 0.05 : 0.03))
      .force("collide", d3.forceCollide((d) => d.r + 1))
      .force("iso", d3.forceRadial(0, W / 2, H / 2).strength((d) => (d.indeg + d.outdeg ? 0 : 0.15)))
      .alphaDecay(big ? 0.035 : 0.025)
      .on("tick", draw)
      .on("end", () => fitView(true));
    if (!big) { net.sim.stop(); net.sim.tick(320); fitView(false); draw(); }
    else setTimeout(() => net.sim && fitView(true), 1800);

    const zoom = d3.zoom().scaleExtent([0.2, 8]).on("zoom", (ev) => { net.transform = ev.transform; draw(); });
    d3.select(canvas).call(zoom).on("dblclick.zoom", null);
    net.zoom = zoom;
  }

  function fitView(animate) {
    if (!net.nodes.length || !net.zoom) return;
    const pts = net.nodes.filter((n) => n.indeg + n.outdeg > 0);
    const use = pts.length ? pts : net.nodes;
    const xs = use.map((n) => n.x), ys = use.map((n) => n.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const pad = 40;
    const k = Math.min(4, (net.W - 2 * pad) / Math.max(1, x1 - x0), (net.H - 2 * pad) / Math.max(1, y1 - y0));
    const t = d3.zoomIdentity.translate(net.W / 2, net.H / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    const sel = d3.select("#netCanvas");
    (animate ? sel.transition().duration(500) : sel).call(net.zoom.transform, t);
  }

  function highlight(cls) {
    if (!net.g || !cls) { net.hi = null; draw(); return; }
    const inst = E.findInstances(net.g, cls, 80);
    const nodes = new Map();
    const edges = new Set();
    const k = net.g.k;
    const E2 = new Set();
    for (let i = 0; i < net.g.src.length; i++) E2.add(net.g.src[i] * k + net.g.dst[i]);
    for (const t of inst) {
      t.forEach((v) => nodes.set(v, (nodes.get(v) || 0) + 1));
      for (const a of t) for (const b of t) if (a !== b && E2.has(a * k + b)) edges.add(a * k + b);
    }
    net.hi = { cls, nodes, edges, count: inst.length };
    const c = E.CLASSES[cls - 1];
    $("#netInfo").innerHTML = inst.length
      ? `Showing <b>${inst.length === 80 ? "the first 80" : inst.length}</b> instances of <b>${c.name}</b> (${c.man}). ${c.desc}`
      : `No instances of <b>${c.name}</b> in this network.`;
    draw();
  }

  function draw() {
    const canvas = $("#netCanvas");
    const ctx = canvas.getContext("2d");
    const { W, H, dpr, transform: t } = net;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(t.x, t.y); ctx.scale(t.k, t.k);
    const hi = net.hi;
    const k = net.g ? net.g.k : 0;
    const dim = !!hi;

    // edges
    ctx.lineWidth = 0.7 / Math.sqrt(t.k);
    for (const pass of [false, true]) {
      ctx.beginPath();
      for (const l of net.links) {
        if (l.mutual !== pass) continue;
        ctx.moveTo(l.source.x, l.source.y); ctx.lineTo(l.target.x, l.target.y);
      }
      ctx.strokeStyle = pass ? (dim ? "rgba(143,160,200,0.10)" : "rgba(143,160,200,0.38)") : (dim ? "rgba(74,82,102,0.12)" : "rgba(90,100,124,0.35)");
      ctx.stroke();
    }

    // highlighted triad edges with arrows
    if (hi) {
      ctx.strokeStyle = "#ffd166"; ctx.fillStyle = "#ffd166";
      ctx.lineWidth = 1.8 / Math.sqrt(t.k);
      for (const key of hi.edges) {
        const a = net.nodes[Math.floor(key / k)], b = net.nodes[key % k];
        const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
        const ex = b.x - dx / L * (b.r + 2), ey = b.y - dy / L * (b.r + 2);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(ex, ey); ctx.stroke();
        const ah = 6 / Math.sqrt(t.k), ang = Math.atan2(dy, dx);
        ctx.beginPath(); ctx.moveTo(ex, ey);
        ctx.lineTo(ex - ah * Math.cos(ang - 0.4), ey - ah * Math.sin(ang - 0.4));
        ctx.lineTo(ex - ah * Math.cos(ang + 0.4), ey - ah * Math.sin(ang + 0.4));
        ctx.closePath(); ctx.fill();
      }
    }

    // nodes
    for (const n of net.nodes) {
      const on = hi && hi.nodes.has(n.i);
      ctx.beginPath();
      ctx.arc(n.x, n.y, on ? n.r + 1.5 : n.r, 0, 2 * Math.PI);
      ctx.globalAlpha = dim && !on ? 0.25 : 1;
      ctx.fillStyle = on ? "#ffd166" : n.color;
      ctx.fill();
      if (net.hover === n) { ctx.lineWidth = 2 / t.k; ctx.strokeStyle = "#fff"; ctx.stroke(); }
    }
    ctx.globalAlpha = 1;
  }

  function onHover(ev) {
    if (!net.sim) return;
    const rect = ev.target.getBoundingClientRect();
    const [x, y] = net.transform.invert([ev.clientX - rect.left, ev.clientY - rect.top]);
    const n = net.sim.find(x, y, 12 / net.transform.k);
    const tip = $("#tooltip");
    if (n !== net.hover) { net.hover = n || null; draw(); }
    if (!n) { tip.classList.add("hidden"); return; }
    const grp = n.grp !== undefined ? `<br>${state.dataset.groupWord} ${esc(n.grp)}` : "";
    const inTri = net.hi && net.hi.nodes.get(n.i) ? `<br>in ${net.hi.nodes.get(n.i)} highlighted triad(s)` : "";
    tip.innerHTML = `<b>Node ${esc(n.id)}</b>${grp}<br>sends to ${n.outdeg} · receives from ${n.indeg}${inTri}`;
    tip.style.left = Math.min(ev.clientX - rect.left + 14, rect.width - 190) + "px";
    tip.style.top = ev.clientY - rect.top + 14 + "px";
    tip.classList.remove("hidden");
  }

  function openInNetwork(resultIndex, cls) {
    switchTab("network");
    const r = state.results[resultIndex] || state.results[0];
    if (r && $("#netWhich").value !== r.key) { $("#netWhich").value = r.key; buildNetwork(r.key); }
    $("#netHighlight").value = String(cls);
    setTimeout(() => highlight(cls), 50);
  }

  /* ===================================================================
   * Fingerprints
   * =================================================================*/
  async function runFingerprint() {
    const ds = state.dataset;
    const top = +$("#fpTop").value;
    const groups = ds.groups.filter((g) => g.size >= 3 && g.internal >= 2).slice(0, top);
    if (groups.length < 2) return;
    const p = params();
    const opts = { ...p, nRandom: 20 };
    const prog = $("#fpProgress");
    const btn = $("#fpRun");
    btn.disabled = true;
    setProgress(prog, 0, "Starting…");
    try {
      const results = await runJobs(groups.map((g) => ({ key: g.key, label: g.label, nodes: g.nodes, edges: ds.flat })), opts,
        (m) => setProgress(prog, (m.job + m.done / m.total) / m.jobs, `${m.label} (${m.job + 1}/${m.jobs})`));
      renderFingerprint(results, groups);
    } catch (e) { alert("Fingerprint failed: " + e.message); }
    finally { btn.disabled = false; setTimeout(() => prog.classList.add("hidden"), 400); }
  }

  function heatColor(v) {
    const a = Math.min(1, Math.abs(v)) * 0.9 + 0.05;
    return v >= 0 ? `rgba(52,211,153,${a})` : `rgba(248,113,113,${a})`;
  }

  function renderFingerprint(results, groups) {
    const sp = results.map((r) => r.classes.map((c) => c.sp));
    const similar = sp.map((row, i) => {
      let best = -2, bi = -1;
      sp.forEach((o, j) => { if (j !== i) { const c = pearson(row, o); if (c > best) { best = c; bi = j; } } });
      return bi >= 0 ? `${esc(results[bi].label)} <span class="muted">(r=${fix(best)})</span>` : "";
    });
    let html = `<thead><tr><th class="l">Group</th>${E.CLASSES.map((c) => `<th title="${c.name}">${c.man}</th>`).join("")}<th class="l">Most similar to</th></tr></thead><tbody>`;
    results.forEach((r, i) => {
      html += `<tr data-key="${esc(r.key)}"><td class="l"><b>${esc(r.label)}</b> <span class="muted">${groups[i].size} nodes</span></td>` +
        r.classes.map((c) => `<td style="background:${heatColor(c.sp)}" title="${c.name}: SP ${fix(c.sp)}, Z ${fix(c.z)}">${fix(c.sp, 2)}</td>`).join("") +
        `<td class="l">${similar[i]}</td></tr>`;
    });
    $("#fpTable").innerHTML = html + "</tbody>";
    document.querySelectorAll("#fpTable tbody tr").forEach((tr) => tr.addEventListener("click", () => {
      $("#selA").value = tr.dataset.key;
      $("#selB").value = "none";
      switchTab("results");
      run();
    }));
  }

  /* ===================================================================
   * Tabs, URL state, wiring
   * =================================================================*/
  function switchTab(name) {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
    if (name === "network" && (state.netDirty || !net.g)) setTimeout(initNetworkView, 30);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function writeHash() {
    if (state.dataset.kind !== "builtin") return;
    const p = params();
    const h = new URLSearchParams({ a: $("#selA").value, b: $("#selB").value, n: p.nRandom, s: p.swapMultiplier, t: p.threshold, seed: p.seed });
    history.replaceState(null, "", "#" + h.toString());
  }

  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const set = (id, v) => { if (v !== null && v !== "") { $(id).value = v; } };
    set("#nRandom", h.get("n")); set("#swaps", h.get("s")); set("#thr", h.get("t")); set("#seed", h.get("seed"));
    return { a: h.get("a"), b: h.get("b") };
  }

  function syncLabels() {
    $("#nRandomVal").textContent = $("#nRandom").value;
    $("#swapsVal").textContent = `${$("#swaps").value} × |E|`;
    $("#thrVal").textContent = `|Z| > ${$("#thr").value}`;
  }

  function readFile(input) {
    return new Promise((resolve, reject) => {
      const f = input.files && input.files[0];
      if (!f) return resolve(null);
      if (/\.gz$/i.test(f.name)) return reject(new Error("Please decompress .gz files before uploading."));
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(fr.error);
      fr.readAsText(f);
    });
  }

  async function handleUpload(textOverride) {
    try {
      const edgeText = textOverride || (await readFile($("#edgeFile")));
      if (!edgeText) return;
      const labelText = await readFile($("#labelFile"));
      const name = textOverride ? "Pasted network" : $("#edgeFile").files[0].name;
      state.dataset = datasetFromText(edgeText, labelText, name);
      state.results = [];
      fillSelectors(null, "none");
      run();
    } catch (e) {
      $("#dataInfo").innerHTML = `<span class="down">${esc(e.message)}</span>`;
    }
  }

  function sampleFile() {
    const txt = "# Triad sample: one directed edge per line (source target)\n# Also accepted: comma/semicolon/tab separators and a 'source,target' header\n" +
      "alice bob\nbob alice\nalice carol\nbob carol\ncarol dave\ndave carol\ndave erin\nerin alice\nerin frank\nfrank dave\nfrank alice\ncarol frank\n";
    download("triad-sample-edges.txt", txt, "text/plain");
  }

  async function init() {
    chartDefaults();
    $("#repoLink").href = REPO_URL;
    $("#footRepo").innerHTML = `<a href="${REPO_URL}" target="_blank" rel="noopener">${REPO_URL.replace("https://", "")}</a>`;

    document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));
    ["#nRandom", "#swaps", "#thr"].forEach((id) => $(id).addEventListener("input", () => { syncLabels(); updateWarning(); }));
    ["#selA", "#selB"].forEach((id) => $(id).addEventListener("change", updateWarning));
    $("#runBtn").addEventListener("click", run);
    $("#csvBtn").addEventListener("click", exportCSV);
    $("#jsonBtn").addEventListener("click", exportJSON);
    $("#pngBtn").addEventListener("click", () => state.charts.z && download("triad-zscores.png",
      dataURLtoBlob(state.charts.z.toBase64Image("image/png", 1))));
    $("#shareBtn").addEventListener("click", async () => {
      writeHash();
      try { await navigator.clipboard.writeText(location.href); $("#shareBtn").textContent = "Link copied ✓"; }
      catch { $("#shareBtn").textContent = "Copy failed: use the address bar"; }
      setTimeout(() => ($("#shareBtn").textContent = "Copy share link"), 1800);
    });
    $("#datasetSel").addEventListener("change", async (e) => {
      const up = e.target.value === "upload";
      $("#uploadBox").classList.toggle("hidden", !up);
      $("#shareBtn").classList.toggle("hidden", up);
      if (!up) { state.dataset = await loadBuiltin(); fillSelectors("g:15", "g:5"); run(); }
    });
    $("#edgeFile").addEventListener("change", () => handleUpload());
    $("#labelFile").addEventListener("change", () => { if ($("#edgeFile").files[0]) handleUpload(); });
    $("#usePaste").addEventListener("click", () => handleUpload($("#pasteEdges").value));
    $("#sampleLink").addEventListener("click", (e) => { e.preventDefault(); sampleFile(); });
    $("#fpRun").addEventListener("click", runFingerprint);
    $("#netWhich").addEventListener("change", (e) => buildNetwork(e.target.value));
    $("#netHighlight").addEventListener("change", (e) => highlight(+e.target.value));
    $("#netReset").addEventListener("click", () => {
      fitView(true);
    });
    $("#netCanvas").addEventListener("mousemove", onHover);
    $("#netCanvas").addEventListener("mouseleave", () => { $("#tooltip").classList.add("hidden"); net.hover = null; draw(); });
    window.addEventListener("resize", () => { if (net.g && $("#view-network").classList.contains("active")) buildNetwork(net.key); });

    const pref = readHash();
    syncLabels();
    state.dataset = await loadBuiltin();
    fillSelectors(pref.a || "g:15", pref.b || "g:5");
    run();
  }

  function dataURLtoBlob(url) {
    const [head, b64] = url.split(",");
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: head.match(/:(.*?);/)[1] });
  }

  init();
})();
