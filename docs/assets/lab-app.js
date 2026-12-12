/* Triad · Discrete Lab. Author: Ahmad Basit. MIT License. */
(function () {
  "use strict";
  const REPO_URL = "https://github.com/suabasit/Triad";
  const L = window.LabEngine, E = window.MotifEngine;
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const LETTERS = ["a", "b", "c", "d", "e", "f"];
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);

  // i, j are 0-based; numeric presets use the elements 1..n
  const PRESETS = {
    ffl: { text: "Feed-forward loop (triad 030T)", n: 3, keep: (i, j) => i < j },
    cycle: { text: "Money cycle a → b → c → a", n: 3, keep: (i, j) => j === (i + 1) % 3 },
    chain: { text: "Layering chain a → b → c → d", n: 4, keep: (i, j) => j === i + 1 },
    divides: { text: "x divides y", n: 6, numeric: true, keep: (i, j) => (j + 1) % (i + 1) === 0 },
    mod: { text: "x ≡ y (mod 3)", n: 6, numeric: true, keep: (i, j) => i % 3 === j % 3 },
    leq: { text: "x ≤ y", n: 4, numeric: true, keep: (i, j) => i <= j },
    coprime: { text: "x and y are coprime", n: 6, numeric: true, keep: (i, j) => gcd(i + 1, j + 1) === 1 },
    empty: { text: "Empty relation", n: 4, keep: () => false },
  };

  const MEANING = {
    reflexive: "every x is related to itself", irreflexive: "no x is related to itself",
    symmetric: "x R y implies y R x", antisymmetric: "x R y and y R x only if x = y",
    transitive: "x R y and y R z imply x R z", total: "any two different elements are comparable",
  };

  const state = { M: null, numeric: false, mask: 11, marked: [] };
  const names = () => state.M.map((_, i) => (state.numeric ? String(i + 1) : LETTERS[i]));

  /* ------------------------------------------------------- digraph SVG */
  /** Draw a digraph. edges: [[i, j, className]], className is edge, hit or extra. */
  function digraph(labels, edges, size, opts) {
    const { id, head = 10, R = size * 0.33, r = 17 } = opts;
    const n = labels.length, c = size / 2;
    const at = (i) => { const a = -Math.PI / 2 + (2 * Math.PI * i) / n; return [c + R * Math.cos(a), c + R * Math.sin(a), a]; };
    const has = new Set(edges.map(([i, j]) => `${i},${j}`));
    const marker = (cls) => `<marker id="${id}-${cls}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="${head}" markerHeight="${head}" markerUnits="userSpaceOnUse" orient="auto"><path class="head ${cls}" d="M0,0L10,5L0,10z"/></marker>`;
    const path = ([i, j, cls]) => {
      const [x1, y1, a] = at(i);
      let d;
      if (i === j) { // loop pointing away from the centre
        const p = (off, len) => `${x1 + len * Math.cos(a + off)},${y1 + len * Math.sin(a + off)}`;
        d = `M${p(-0.5, r)} C${p(-0.6, r * 3)} ${p(0.6, r * 3)} ${p(0.5, r + 2)}`;
      } else {
        const [x2, y2] = at(j), dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
        const mutual = has.has(`${j},${i}`); // bend the two directions apart, along the normal (-uy, ux)
        const bend = mutual ? 0.2 * len : 0, tilt = mutual ? 0.28 * r : 0;
        const start = [x1 + r * ux - tilt * uy, y1 + r * uy + tilt * ux];
        const end = [x2 - (r + 2) * ux - tilt * uy, y2 - (r + 2) * uy + tilt * ux];
        d = `M${start} Q${(x1 + x2) / 2 - uy * bend},${(y1 + y2) / 2 + ux * bend} ${end}`;
      }
      return `<path class="${cls}" d="${d}" marker-end="url(#${id}-${cls})"/>`;
    };
    return `<svg class="digraph" viewBox="0 0 ${size} ${size}" role="img" aria-label="Directed graph"><defs>${["edge", "extra", "hit"].map(marker).join("")}</defs>${edges.map(path).join("")}` +
      labels.map((t, i) => { const [x, y] = at(i); return `<circle cx="${x}" cy="${y}" r="${r}"/><text x="${x}" y="${y}">${t}</text>`; }).join("") + "</svg>";
  }

  /* ------------------------------------------------------ relation tab */
  function setRelation(M, numeric = state.numeric) {
    state.M = M; state.numeric = numeric; state.marked = [];
    renderRelation();
  }

  function setCustom(M) {
    $("#preset").value = "";
    setRelation(M);
  }

  function renderRelation() {
    const M = state.M, n = M.length, N = names();
    const marked = new Set(state.marked.map(String));
    $("#setSize").value = n;
    $("#setSizeVal").textContent = `{${N.join(", ")}}`;

    $("#matrix").innerHTML = `<thead><tr><th scope="col">R</th>${N.map((x) => `<th scope="col">${x}</th>`).join("")}</tr></thead><tbody>` +
      M.map((row, i) => `<tr><th scope="row">${N[i]}</th>${row.map((v, j) =>
        `<td><button class="cell ${v ? "on" : ""} ${marked.has(`${i},${j}`) ? "mark" : ""}" data-i="${i}" data-j="${j}" aria-pressed="${v}" aria-label="${N[i]} related to ${N[j]}">${v ? 1 : 0}</button></td>`).join("")}</tr>`).join("") + "</tbody>";

    const edges = [], pairs = [];
    M.forEach((row, i) => row.forEach((v, j) => {
      const hit = marked.has(`${i},${j}`);
      if (v) { edges.push([i, j, hit ? "hit" : "edge"]); pairs.push(`(${N[i]},${N[j]})`); } else if (hit) edges.push([i, j, "extra"]);
    }));
    $("#relGraph").innerHTML = digraph(N, edges, 340, { id: "rel" });
    $("#pairSet").textContent = `R = {${pairs.join(", ")}}`;

    const props = L.properties(M, N);
    $("#props").innerHTML = Object.entries(props).map(([k, p]) =>
      `<button class="prop ${p.holds ? "yes" : "no"}" data-prop="${k}" ${p.holds ? "disabled" : ""}>
        <span class="pn">${p.holds ? "✓" : "✗"} ${k}</span><span class="pm">${MEANING[k]}</span>${p.holds ? "" : `<span class="pw">${p.why}</span>`}</button>`).join("");
    $$("#props .prop.no").forEach((b) => b.addEventListener("click", () => { state.marked = props[b.dataset.prop].cells; renderRelation(); }));

    renderKind(M, N);
    renderClosures(M, N);
    $("#triadLink").classList.toggle("hidden", n !== 3);
    $$("#matrix .cell").forEach((b) => b.addEventListener("click", () => {
      const { i, j } = b.dataset, next = L.copy(M);
      next[i][j] = !next[i][j];
      setCustom(next);
      $(`#matrix .cell[data-i="${i}"][data-j="${j}"]`).focus({ preventScroll: true });
    }));
    writeHash();
  }

  function renderKind(M, N) {
    const kinds = L.kinds(M);
    const named = kinds.map((k) => `${/^[aeiou]/.test(k) ? "an" : "a"} <b>${k}</b>`);
    let html = named.length ? `R is ${named.join(" and ")}.` : "R is not an equivalence relation, an order or a function.";
    if (kinds.includes("equivalence relation")) {
      html += `<br>It splits the set into classes: <code>${L.equivalenceClasses(M).map((c) => `{${c.map((i) => N[i]).join(", ")}}`).join("  ")}</code>`;
    }
    if (kinds.includes("partial order") || kinds.includes("total order")) {
      html += `<br>Hasse diagram edges: <code>${L.covers(M).map(([i, j]) => `${N[i]}–${N[j]}`).join("  ") || "none"}</code>`;
    }
    $("#kind").innerHTML = html;
  }

  function renderClosures(M, N) {
    const list = [["Reflexive", L.reflexiveClosure(M), "Adds the missing diagonal pairs."],
                  ["Symmetric", L.symmetricClosure(M), "Adds every reversed pair."],
                  ["Transitive", L.transitiveClosure(M), "Warshall's algorithm: adds (x, z) whenever a path leads from x to z."]];
    $("#closures").innerHTML = list.map(([name, C, how], k) => {
      const added = [];
      C.forEach((row, i) => row.forEach((v, j) => v && !M[i][j] && added.push(`(${N[i]},${N[j]})`)));
      return `<div class="closure"><h4>${name}</h4><p>${how}</p>
        <p class="adds">${added.length ? `Adds ${added.length}: <code>${added.join(" ")}</code>` : "Nothing to add."}</p>
        <button class="btn ghost small" data-k="${k}" ${added.length ? "" : "disabled"}>Apply</button></div>`;
    }).join("");
    $$("#closures button").forEach((b) => b.addEventListener("click", () => setCustom(list[b.dataset.k][1])));
  }

  /* --------------------------------------------------------- triad tab */
  const maskEdges = (mask) => L.BIT_PAIRS.filter((_, b) => (mask >> b) & 1).map(([i, j]) => [i, j, "edge"]);

  function renderTriad() {
    const mask = state.mask, a = L.anatomy(mask), T = ["a", "b", "c"];
    $("#edgeToggles").innerHTML = L.BIT_PAIRS.map(([i, j], b) =>
      `<button class="etoggle ${(mask >> b) & 1 ? "on" : ""}" data-b="${b}" aria-pressed="${!!((mask >> b) & 1)}">${T[i]} → ${T[j]}</button>`).join("");
    $("#triadGraph").innerHTML = digraph(T, maskEdges(mask), 260, { id: "tri", R: 85 });
    const cls = a.connected ? E.CLASSES.find((c) => c.code === a.code) : null;
    $("#triadName").innerHTML = (cls
      ? `<h3>Class ${cls.id} of 13</h3><p class="big">${cls.name} <span class="muted mono">${cls.man}</span></p><p>${cls.desc}</p>`
      : `<h3>Not a triad class</h3><p class="big">Disconnected</p><p>At least one node has no edge to the others, so the census skips it.</p>`) +
      `<p>Canonical code <b class="mono">${a.code}</b> = <b class="mono">${a.code.toString(2).padStart(6, "0")}</b><sub>2</sub></p>
      <p>Symmetries (automorphisms): <b>${a.automorphisms}</b>, so there ${a.labellings === 1 ? "is" : "are"} 3!/${a.automorphisms} = <b>${a.labellings}</b> labelled version${a.labellings === 1 ? "" : "s"}.</p>`;
    $("#permTable").innerHTML = `<thead><tr><th>(x0, x1, x2)</th>${L.BIT_PAIRS.map(([i, j], b) => `<th>x${i}→x${j}<br>${1 << b}</th>`).join("")}<th>Code</th></tr></thead><tbody>` +
      a.orderings.map((o) => `<tr class="${o.code === a.code ? "best" : ""}"><td>(${o.perm.map((x) => T[x]).join(", ")})</td>${o.bits.map((x) => `<td class="bit${x}">${x}</td>`).join("")}<td><b>${o.code}</b>${o.code === a.code ? " min" : ""}</td></tr>`).join("") + "</tbody>";
    $$("#classGrid button").forEach((b) => b.classList.toggle("sel", !!cls && +b.dataset.code === cls.code));
    $$("#edgeToggles button").forEach((b) => b.addEventListener("click", () => {
      state.mask ^= 1 << +b.dataset.b;
      renderTriad();
      $(`#edgeToggles [data-b="${b.dataset.b}"]`).focus({ preventScroll: true });
    }));
    writeHash();
  }

  function renderClassGrid() {
    $("#classGrid").innerHTML = E.CLASSES.map((c) =>
      `<button data-code="${c.code}">${digraph(["", "", ""], maskEdges(c.code), 90, { id: "c" + c.code, r: 6, R: 32, head: 8 })}<span class="mono">${c.man}</span><span class="cn">${c.name}</span></button>`).join("");
    $$("#classGrid button").forEach((b) => b.addEventListener("click", () => {
      state.mask = +b.dataset.code;
      renderTriad();
      window.scrollTo({ top: 0, behavior: "smooth" });
    }));
  }

  /* ------------------------------------------------------------ wiring */
  // The address bar always describes the current view, so any state can be shared as a link.
  function writeHash() {
    const bits = state.M.map((row) => row.map((v) => (v ? 1 : 0)).join("")).join("-");
    history.replaceState(null, "", `#tab=${$(".tab.active").dataset.tab}&r=${bits}${state.numeric ? "&num=1" : ""}&t=${state.mask}`);
  }

  function readHash() {
    const q = new URLSearchParams(location.hash.slice(1));
    const rows = (q.get("r") || "").split("-");
    if (rows.length >= 2 && rows.length <= 6 && rows.every((x) => x.length === rows.length && /^[01]+$/.test(x))) {
      state.M = rows.map((x) => [...x].map((b) => b === "1"));
      state.numeric = q.get("num") === "1";
      $("#preset").value = "";
    }
    const t = parseInt(q.get("t"), 10);
    if (t >= 0 && t < 64) state.mask = t;
    return ["relation", "triad", "map"].includes(q.get("tab")) ? q.get("tab") : "relation";
  }

  function switchTab(name) {
    $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + name));
    window.scrollTo({ top: 0 });
    writeHash();
  }

  function init() {
    $("#repoLink").href = REPO_URL;
    $("#footRepo").innerHTML = `<a href="${REPO_URL}" target="_blank" rel="noopener">${REPO_URL.replace("https://", "")}</a>`;
    $$("[data-src]").forEach((a) => { a.href = `${REPO_URL}/blob/main/${a.dataset.src}`; a.target = "_blank"; a.rel = "noopener"; });
    $("#preset").innerHTML = `<option value="">Custom</option>` + Object.entries(PRESETS).map(([k, p]) => `<option value="${k}">${p.text}</option>`).join("");
    $("#preset").value = "ffl";
    state.M = L.make(3, PRESETS.ffl.keep);
    const tab = readHash();

    $$(".tab").forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));
    $("#preset").addEventListener("change", (e) => {
      const p = PRESETS[e.target.value];
      if (p) setRelation(L.make(p.n, p.keep), !!p.numeric);
    });
    $("#setSize").addEventListener("input", (e) => {
      const old = state.M;
      setCustom(L.make(+e.target.value, (i, j) => old[i] && old[i][j]));
    });
    $("#randomBtn").addEventListener("click", () => setCustom(L.make(state.M.length, () => Math.random() < 0.35)));
    $("#triadLink").addEventListener("click", () => {
      state.mask = L.BIT_PAIRS.reduce((m, [i, j], b) => m | (state.M[i][j] ? 1 << b : 0), 0);
      renderTriad();
      switchTab("triad");
    });
    renderClassGrid();
    renderRelation();
    renderTriad();
    switchTab(tab);
  }

  init();
})();
