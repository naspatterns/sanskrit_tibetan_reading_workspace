// v2 시제품 — "단어 하나 = 요청 하나".
// 조각 번호 = FNV-1a 32bit(정규화 표제어 UTF-8) mod N  (scripts/build_shards.py와 동일)
//   data/core/<hex>.json.gz     주요 사전 본문 + 대역어(q) + 다른 층 건수 요약(m)
//   data/more/<hex>.json.gz     그 밖의 사전 (묶음을 펼칠 때만)
//   data/grammar/<hex>.json.gz  곡용표·활용 등 (버튼을 누를 때만)
//   data/ac/<hex>.json.gz       자동완성 (앞 2글자별)
//   data/forms/<hex>.json.gz    활용형 → 어간 역색인 (scripts/build_forms.py)
(function () {
  "use strict";
  const H = window.Hamsa; // common.js
  const { normalize, fnv1a, fetchGz, shardPath, formsPath, declPath, describeCodes, pickAnalyses } = H;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // 기본 화면에 먼저 놓는 순서 (핵심 층 안에서)
  // 정본 작품은 id, 아직 정본이 없는 사전은 기존 이름으로 가리킨다.
  const PRIORITY = [
    "mw1899", "apte1957", "macdse.dict", "bhsd", "ped", "buddhadatta",
    "rangjung-yeshe", "hopkins2015", "t84000", "tshig-mdzod-chen-mo", "greatdict",
  ];
  const GROUPS = [
    ["en", "영어 풀이"], ["de", "독일어 풀이"], ["fr", "불어·라틴어 풀이"], ["bo", "티벳어 풀이"],
    ["sa", "산스크리트 풀이"], ["cjk", "한문·일본어 풀이"], ["equiv", "대역어 목록"],
    ["reverse", "영어→산스크리트"], ["etc", "그 밖"],
  ];
  const groupOf = (d) => d.group || "etc";
  const prio = (id) => {
    const i = PRIORITY.indexOf(meta.dicts[id].name || String(id));
    return i < 0 ? 99 : i;
  };

  let meta = null;
  let formsMeta = null;
  let current = { norm: "", raw: "", hl: "", token: 0 };

  const acPath = (norm) =>
    "ac/" + [...norm.slice(0, norm.charCodeAt(0) >= 0x2e80 ? 1 : 2)].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("") + ".json.gz";

  const kb = (n) => (n / 1024).toFixed(1) + "KB";
  function perf(label, r) {
    const p = $("perf");
    p.hidden = false;
    const span = el("span");
    span.append(label + " ");
    span.append(el("b", null, r.cached ? "캐시" : Math.round(r.ms) + "ms"));
    if (!r.cached) span.append(" · " + kb(r.bytes) + " · 요청 1회");
    if (p.childNodes.length) p.append("　|　");
    p.append(span);
  }

  // ── 본문 카드 ────────────────────────────────────────────────────
  // 본문 첫 줄이 표제어를 되풀이하면 뗀다.
  function cleanBody(body, norm) {
    const nl = body.indexOf("\n");
    if (nl > 0 && nl < 80 && normalize(body.slice(0, nl)) === norm) {
      let rest = body.slice(nl + 1).replace(/^\s+/, "");
      // 변환 과정에서 본문 앞에 표제어가 한 번 더 붙어 있다 ("dharmam. …" = dharma + "m. …")
      for (let L = norm.length; L <= norm.length + 3 && L <= rest.length; L++) {
        if (normalize(rest.slice(0, L)) === norm && !/\p{M}/u.test(rest[L] || "")) { rest = rest.slice(L); break; }
      }
      return rest.replace(/^\s+/, "");
    }
    return body;
  }

  function card(dict, items, norm) {
    const c = el("article", "card");
    const h = el("h2", null, dict.label);
    if (items.length > 1) h.append(el("small", null, items.length + "항목"));
    c.append(h);
    const body = el("div", "body clamp");
    // 한 카드에 표제어가 여럿이면(dharma / dhārma) 각 토막에 표제어를 붙인다
    const multi = new Set(items.map((it) => it[1])).size > 1;
    for (const it of items) {
      const seg = el("div", "seg");
      if (multi) seg.append(el("b", "seg-hw", it[1]), "\n");
      if (it[3]) {
        seg.append(el("span", "ko", it[3]));
        seg.append(el("span", "orig", cleanBody(it[2], norm)));
      } else {
        seg.append(cleanBody(it[2], norm));
      }
      body.append(seg);
    }
    c.append(body);
    const btn = el("button", "toggle", "펼치기");
    btn.onclick = () => {
      const open = body.classList.toggle("clamp");
      btn.textContent = open ? "펼치기" : "접기";
    };
    c.append(btn);
    // 넘치지 않으면 버튼을 숨긴다
    requestAnimationFrame(() => { if (body.scrollHeight <= body.clientHeight + 2) btn.hidden = true; });
    return c;
  }

  function byDict(items) {
    const m = new Map();
    for (const it of items) {
      if (!m.has(it[0])) m.set(it[0], []);
      m.get(it[0]).push(it);
    }
    return m;
  }

  // ── 대역어 ───────────────────────────────────────────────────────
  function equivBox(q) {
    const merged = new Map();
    const CJK = /[\u2e80-\u9fff]/;
    for (let e of q) {
      // 일부 소스(Yogācārabhūmi 색인)는 한문 표제어 행의 칸 순서가 뒤바뀌어 있다: [한문, 티벳어, …, 산스크리트]
      if (CJK.test(e[0]) && e[4] && !CJK.test(e[4])) e = [e[4], e[1], e[2], e[3], e[0]];
      const key = [e[0], e[1], e[4] || ""].join("|");
      if (!merged.has(key)) merged.set(key, { skt: e[0], tib: e[1], zh: e[4] || "", src: new Set() });
      const src = meta.stats.equiv_sources[e[2]] || "?";
      merged.get(key).src.add(src === "mahavyutpatti" && e[5] ? "Mvy " + e[5] : src);
    }
    const rows = [...merged.values()].sort((a, b) => (b.src.size - a.src.size) || (!!b.zh - !!a.zh));
    const box = el("section", "eq");
    box.append(el("h3", null, "대역어 (산스크리트 · 티벳어 · 한문)"));
    const table = el("table");
    const LIMIT = 5;
    rows.forEach((r, i) => {
      const tr = el("tr");
      if (i >= LIMIT) tr.hidden = true;
      for (const v of [r.skt, r.tib]) {
        const td = el("td");
        if (v) {
          const a = el("a", null, v);
          a.onclick = () => go(v);
          td.append(a);
        }
        tr.append(td);
      }
      tr.append(el("td", null, r.zh));
      tr.append(el("td", "src", [...r.src].join(", ")));
      table.append(tr);
    });
    box.append(table);
    if (rows.length > LIMIT) {
      const more = el("a", "more-eq", "나머지 " + (rows.length - LIMIT) + "건 보기");
      more.onclick = () => { table.querySelectorAll("tr[hidden]").forEach((t) => (t.hidden = false)); more.remove(); };
      box.append(more);
    }
    return box;
  }

  // ── 곡용표 ───────────────────────────────────────────────────────
  const CASES = [
    ["Nominative", "주격"], ["Vocative", "호격"], ["Accusative", "대격"], ["Instrumental", "구격"],
    ["Dative", "여격"], ["Ablative", "탈격"], ["Genitive", "속격"], ["Locative", "처격"],
  ];
  const GENDER = { m: "남성", n: "중성", f: "여성", x: "성 구별 없음" };

  // t = [성, 어간, 8격 × [단수[], 양수[], 복수[]], 덧붙임]  (data/decl, build_forms.py가 원본 표에서 만든다)
  function declTable(t, queryNorm) {
    const [g, stem, rows, extra] = t;
    const box = el("div", "decl");
    const h = el("h3");
    h.append(el("em", null, stem.replace(/_\d+$/, "")), " — " + (GENDER[g] || g));
    box.append(h);
    const table = el("table");
    const thead = el("thead");
    const hr = el("tr");
    for (const x of ["", "단수", "양수", "복수"]) hr.append(el("th", null, x));
    thead.append(hr);
    table.append(thead);
    const tb = el("tbody");
    rows.forEach((cells, i) => {
      const tr = el("tr");
      tr.append(el("th", null, CASES[i][1]));
      for (const forms of cells) {
        const td = el("td");
        if (cells.length === 1) td.colSpan = 3; // 수를 가릴 수 없는 줄 (산스크리트 표기판에서 보충한 표)
        forms.forEach((f, k) => {
          if (k) td.append(" / ");
          const s = el("span", null, f);
          if (normalize(f) === queryNorm) { s.className = "hitform"; td.className = "hit"; }
          td.append(s);
        });
        tr.append(td);
      }
      tb.append(tr);
    });
    table.append(tb);
    box.append(table);
    if (extra) box.append(el("div", "extra", extra.replace("Compound", "복합어 앞:").replace("Adverb", "· 부사:")));
    return box;
  }

  async function openGrammar(norm) {
    $("panel").hidden = false;
    $("panel-title").textContent = "문법 자료 — " + norm;
    const out = $("panel-body");
    out.textContent = "불러오는 중…";
    const [dr, r] = await Promise.all([
      formsMeta && formsMeta.decl_shards ? fetchGz(declPath(norm)).catch(() => null) : null,
      fetchGz(shardPath("grammar", norm)),
    ]);
    if (dr) perf("곡용표", dr);
    const tables = ((dr && dr.data && dr.data[norm]) || []).slice();
    const items = (r.data && r.data[norm]) || [];
    out.textContent = "";
    // 찾던 형태가 들어 있는 표, 그다음 남성·중성·여성 순
    const hasHit = (t) => t[2].some((cells) => cells.some((fs) => fs.some((f) => normalize(f) === current.hl)));
    const gi = (t) => "mnfx".indexOf(t[0]);
    tables.sort((a, b) => (hasHit(b) - hasHit(a)) || (gi(a) - gi(b)));
    for (const t of tables) out.append(declTable(t, current.hl));
    for (const it of items) {
      const d = meta.dicts[it[0]];
      const det = el("details", "ref");
      det.append(el("summary", null, d.label));
      det.append(el("div", "body", cleanBody(it[2], norm)));
      out.append(det);
    }
    if (!out.childNodes.length) out.append(el("p", "empty", "이 표제어의 문법 자료가 없습니다."));
  }

  function formsBox(list, norm) {
    // 어간별로 묶는다. 표제어 자신(어간 = 검색어)은 곡용표 버튼이 대신하므로 뺀다.
    const byStem = new Map();
    for (const [form, stem, codes, gloss] of list) {
      if (normalize(stem.replace(/_\d+$/, "")) === norm && /^[mnfx]/.test(codes) && !gloss) continue;
      const key = stem + "|" + (gloss || "");
      if (!byStem.has(key)) byStem.set(key, { stem, gloss, forms: [] });
      byStem.get(key).forms.push([form, codes]);
    }
    if (!byStem.size) return null;
    const box = el("section", "forms");
    box.append(el("h3", null, "활용형 분석"));
    const LIMIT = 6;
    let i = 0;
    for (const g of byStem.values()) {
      const row = el("div", "form-row");
      if (i++ >= LIMIT) row.hidden = true;
      const isVerb = "vX".includes(g.forms[0][1][0]);
      const stem = g.stem.replace(/_\d+$/, ""); // Heritage의 동음이의 번호(sa_2)는 떼고 보여 준다
      const a = el("a", "stem", (isVerb ? "√" : "") + stem);
      a.onclick = () => go(stem, isVerb ? {} : { hl: norm, grammar: true });
      row.append(a);
      if (g.gloss) row.append(el("span", "gloss", " (" + g.gloss + ")"));
      row.append(" 의 ");
      row.append(el("span", "ana", g.forms.map(([form, codes]) =>
        (g.forms.length > 1 ? form + ": " : "") + describeCodes(codes)).join(" / ")));
      box.append(row);
    }
    if (byStem.size > LIMIT) {
      const more = el("a", "more-eq", "나머지 " + (byStem.size - LIMIT) + "개 어간 보기");
      more.onclick = () => { box.querySelectorAll(".form-row[hidden]").forEach((r) => (r.hidden = false)); more.remove(); };
      box.append(more);
    }
    return box;
  }

  // ── 검색 ─────────────────────────────────────────────────────────
  async function search(raw, opts) {
    opts = opts || {};
    const norm = normalize(raw);
    const token = ++current.token;
    current.norm = norm;
    current.raw = raw;
    current.hl = opts.hl || norm;
    const out = $("result");
    $("perf").textContent = "";
    $("panel").hidden = true;
    if (!norm) { out.textContent = ""; return; }

    const [r, fr] = await Promise.all([
      fetchGz(shardPath("core", norm)),
      formsMeta ? fetchGz(formsPath(norm)).catch(() => null) : null,
    ]);
    if (token !== current.token) return;
    perf("핵심 결과", r);
    if (fr) perf("활용형", fr);
    const rec = r.data && r.data[norm];
    const analyses = fr && fr.data && fr.data[norm] ? pickAnalyses(fr.data[norm], raw) : [];
    const fbox = analyses.length ? formsBox(analyses, norm) : null;
    out.textContent = "";
    if (!rec) {
      if (fbox) {
        const head = el("div", "head");
        head.append(el("h1", null, raw));
        out.append(head, fbox);
        out.append(el("p", "hint", "이 형태 자체는 표제어가 아닙니다. 위 어간을 눌러 사전 풀이와 곡용표를 보세요."));
        return;
      }
      out.append(el("p", "empty", "“" + raw + "”에 해당하는 표제어가 없습니다."));
      const s = await suggest(norm, 12);
      if (s.length && token === current.token) {
        const p = el("p", "sugg", "비슷한 표제어: ");
        for (const w of s) { const a = el("a", null, w); a.onclick = () => go(w); p.append(a); }
        out.append(p);
      }
      return;
    }

    const counts = rec.m || {};
    const head = el("div", "head");
    head.append(el("h1", null, (rec.h && rec.h[0] && rec.h[0][1]) || raw));
    const grammarN = Object.keys(counts).filter((id) => meta.dicts[id].layer === "grammar")
      .reduce((a, id) => a + counts[id], 0);
    if (grammarN) {
      const hasDecl = !!counts.decl;
      const chip = el("button", "chip", hasDecl ? "곡용표 · 문법 자료" : "문법 자료");
      chip.onclick = () => openGrammar(norm);
      head.append(chip);
    }
    out.append(head);
    if (fbox) out.append(fbox);

    if (rec.q && rec.q.length) out.append(equivBox(rec.q));
    if (opts.grammar && grammarN) openGrammar(norm);

    if (rec.h && rec.h.length) {
      const groups = byDict(rec.h);
      const order = [...groups.keys()].sort((a, b) => prio(a) - prio(b));
      for (const id of order) out.append(card(meta.dicts[id], groups.get(id), norm));
    } else if (!(rec.q && rec.q.length)) {
      out.append(el("p", "hint", "주요 사전에는 이 표제어가 없습니다. 아래에서 다른 사전을 펼쳐 보세요."));
    }

    // 더 찾아보기: 건수만 먼저 보여 주고, 누르면 그때 받는다
    const moreIds = Object.keys(counts).filter((id) => meta.dicts[id].layer === "more");
    if (moreIds.length) {
      const sec = el("section", "sec");
      const total = moreIds.reduce((a, id) => a + counts[id], 0);
      sec.append(el("h3", null, "더 찾아보기 — 다른 사전 " + moreIds.length + "종 " + total + "건"));
      const bar = el("div", "groups");
      const moreOut = el("div");
      moreOut.id = "more-out";
      for (const [gid, gname] of GROUPS) {
        const ids = moreIds.filter((id) => groupOf(meta.dicts[id]) === gid);
        if (!ids.length) continue;
        const btn = el("button", "group");
        btn.append(gname + " ", el("b", null, String(ids.length)), el("small", null, "종"));
        btn.onclick = async () => {
          bar.querySelectorAll(".group").forEach((b) => b.classList.remove("open"));
          btn.classList.add("open");
          moreOut.textContent = "불러오는 중…";
          const mr = await fetchGz(shardPath("more", norm));
          if (token !== current.token) return;
          perf("더 찾아보기", mr);
          moreOut.textContent = "";
          const g = byDict(((mr.data && mr.data[norm]) || []).filter((it) => ids.includes(String(it[0]))));
          const sorted = [...g.keys()].sort((a, b) => meta.dicts[a].tier - meta.dicts[b].tier);
          for (const id of sorted) moreOut.append(card(meta.dicts[id], g.get(id), norm));
        };
        bar.append(btn);
      }
      sec.append(bar, moreOut);
      out.append(sec);
    }
  }

  // ── 자동완성 ─────────────────────────────────────────────────────
  async function suggest(norm, limit) {
    if (norm.length < 2 && norm.charCodeAt(0) < 0x2e80) return [];
    const r = await fetchGz(acPath(norm));
    const arr = r.data || [];
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] < norm) lo = mid + 1; else hi = mid; }
    const res = [];
    for (let i = lo; i < arr.length && res.length < limit; i++) {
      if (!arr[i].startsWith(norm)) break;
      res.push(arr[i]);
    }
    return res;
  }

  let acToken = 0, acSel = -1;
  async function showAc() {
    const list = $("ac");
    const norm = normalize($("q").value);
    const t = ++acToken;
    const items = await suggest(norm, 12);
    if (t !== acToken) return;
    list.textContent = "";
    acSel = -1;
    for (const w of items) {
      const li = el("li", null, w);
      li.onmousedown = (e) => { e.preventDefault(); go(w); };
      list.append(li);
    }
    list.hidden = !items.length;
  }

  function go(word, opts) {
    word = (word || "").trim();
    if (!word) return;
    document.body.classList.remove("home");
    $("q").value = word;
    $("ac").hidden = true;
    history.replaceState(null, "", "?q=" + encodeURIComponent(word));
    search(word, opts);
  }

  async function main() {
    await H.init();
    meta = H.meta;
    formsMeta = H.formsMeta;
    const q = $("q");
    q.addEventListener("input", showAc);
    q.addEventListener("keydown", (e) => {
      const lis = [...$("ac").children];
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!lis.length) return;
        e.preventDefault();
        acSel = (acSel + (e.key === "ArrowDown" ? 1 : -1) + lis.length) % lis.length;
        lis.forEach((li, i) => li.classList.toggle("on", i === acSel));
      } else if (e.key === "Enter") {
        go(acSel >= 0 && lis[acSel] ? lis[acSel].textContent : q.value);
      } else if (e.key === "Escape") {
        $("ac").hidden = true;
      }
    });
    q.addEventListener("blur", () => setTimeout(() => ($("ac").hidden = true), 100));
    $("panel-close").onclick = () => ($("panel").hidden = true);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") $("panel").hidden = true; });
    $("btn-search").onclick = () => { if (q.value.trim()) go(q.value); else q.focus(); };
    document.querySelectorAll(".homehint a[data-q]").forEach((a) => (a.onclick = () => go(a.dataset.q)));
    const init = new URLSearchParams(location.search).get("q");
    if (init) go(init); else q.focus();
  }

  main().catch((e) => { $("result").textContent = "데이터를 불러오지 못했습니다: " + e.message; });
})();
