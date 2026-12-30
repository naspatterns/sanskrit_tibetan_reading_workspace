// 문장 분석 (실험) — 구절을 단어로 나눠 사전 풀이와 문법 분석을 붙인다.
//   티벳어: 음절(tsheg) 단위로 사전 표제어와 가장 길게 맞는 묶음을 고른다 (data/tibhw: 첫 음절별 표제어 목록)
//   산스크리트: 띄어 쓴 단어마다 표제어(data/core)와 활용형 역색인(data/forms)을 찾는다.
//               못 찾으면 어말 sandhi를 되돌린 후보를 차례로 시도한다. 단어 안의 sandhi·복합어는 나누지 못한다.
(function () {
  "use strict";
  const H = window.Hamsa;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const norm = (s) => window.Translit.normalizeHeadword(s || "");
  let stat = { n: 0, bytes: 0, t0: 0 };
  async function get(path) {
    const r = await H.fetchGz(path);
    if (!r.cached) { stat.n++; stat.bytes += r.bytes; }
    return r.data;
  }

  // ── 풀이 한 줄 ───────────────────────────────────────────────────
  const GLOSS_SA = ["mw1899", "apte1957", "macdse.dict", "bhsd", "ped", "buddhadatta"];
  const GLOSS_BO = ["rangjung-yeshe", "hopkins2015", "t84000", "tshig-mdzod-chen-mo"];
  const SHORT = { mw1899: "MW", apte1957: "Apte", "macdse.dict": "Macdonell", bhsd: "BHSD", "rangjung-yeshe": "RY",
    hopkins2015: "Hopkins", t84000: "84000", ped: "PED", buddhadatta: "Buddhadatta", "tshig-mdzod-chen-mo": "tshig mdzod" };
  const dictKey = (id) => H.meta.dicts[id].name || String(id);

  // 표제어 → {exists, glosses: [[사전, 요약]], eq: 대역어 요약}
  // form을 주면(산스크리트) 구별 부호까지 같은 표제어만 인정한다: mayā 가 maya·māya 항목을 끌어오지 않도록.
  const fold = (s) => s.normalize("NFC").toLowerCase().replace(/[ṃṁ]/g, "m");
  async function lookup(key, form) {
    const data = await get(H.shardPath("core", key));
    const rec = data && data[key];
    if (!rec) return { exists: false, glosses: [] };
    const GLOSS_ORDER = form ? GLOSS_SA : GLOSS_BO; // form 없이 부르는 쪽은 티벳어
    const strict = form && /[^\x00-\x7f]/.test(current.text);
    const items = (rec.h || []).filter((it) => !strict || fold(it[1]) === fold(form));
    if (strict && !items.length) return { exists: false, glosses: [] };
    const best = new Map();
    for (const it of items) {
      const k = dictKey(it[0]);
      if (GLOSS_ORDER.includes(k) && !best.has(k)) best.set(k, it);
    }
    const glosses = GLOSS_ORDER.filter((k) => best.has(k)).slice(0, 2).map((k) => {
      let body = best.get(k)[2].replace(/\s*\n\s*/g, " ; ").replace(/\s+/g, " ").trim();
      if (body.length > 190) body = body.slice(0, 190).replace(/\s\S*$/, "") + " …";
      return [SHORT[k] || k, body];
    });
    let eq = "";
    if (rec.q && rec.q.length && !glosses.length) {
      const other = new Set();
      for (const e of rec.q) {
        const a = norm(e[0]) === key ? e[1] : e[0];
        if (a) other.add(a);
        if (other.size >= 4) break;
      }
      eq = [...other].join(", ");
    }
    return { exists: !!(items.length || (!strict && (rec.q || rec.m))), glosses, eq };
  }

  function glossLines(box, info) {
    for (const [d, body] of info.glosses) {
      const g = el("span", "gl");
      g.append(el("b", null, d), body);
      box.append(g);
    }
    if (info.eq) {
      const g = el("span", "gl");
      g.append(el("b", null, "대역어"), info.eq);
      box.append(g);
    }
    if (info.exists && !info.glosses.length && !info.eq) box.append(el("span", "gl", "주요 사전에는 없고 다른 사전에 있습니다."));
  }

  const dictLink = (word, text) => {
    const a = el("a", null, text || word);
    a.href = "./?q=" + encodeURIComponent(word);
    a.target = "hamsa-dict";
    return a;
  };

  // ── 산스크리트 ───────────────────────────────────────────────────
  // 어말 sandhi를 되돌린 후보. [후보, 설명]
  function sandhiCandidates(t) {
    const out = [];
    const add = (s, why) => { if (s && s !== t && !out.some((x) => x[0] === s)) out.push([s, why]); };
    let s = t;
    if (/^['’]/.test(s)) { s = "a" + s.slice(1); add(s, "' → a"); }
    if (/^ch/.test(s)) add("ś" + s.slice(2), "ch- → ś-");
    const end = (re, to, why) => { if (re.test(s)) add(s.replace(re, to), why); };
    end(/o$/, "aḥ", "-o → -aḥ");
    end(/[śsṣr]$/, "ḥ", "어말 → -ḥ");
    end(/d$/, "t", "-d → -t");
    end(/g$/, "k", "-g → -k");
    end(/b$/, "p", "-b → -p");
    end(/ḍ$/, "ṭ", "-ḍ → -ṭ");
    end(/[ñṅ]$/, "n", "비음 동화 → -n");
    end(/c$/, "t", "-c → -t");
    end(/j$/, "t", "-j → -t");
    end(/l$/, "t", "-l → -t");
    end(/n$/, "t", "-n → -t");
    end(/y$/, "i", "-y → -i");
    end(/v$/, "u", "-v → -u");
    end(/ā$/, "āḥ", "-ā → -āḥ");
    end(/a$/, "aḥ", "-a → -aḥ");
    end(/a$/, "e", "-a → -e");
    return out;
  }

  // ── 단어 안의 sandhi·복합어 분해 ─────────────────────────────────
  // 자리를 옮겨 가며 둘로 자르고(필요하면 융합된 모음을 되돌려), 양쪽이 모두 활용형 역색인에 있는 조합만 남긴다.
  const FUSE = {
    "ā": [["a", "a"], ["a", "ā"], ["ā", "a"], ["ā", "ā"]],
    "ī": [["i", "i"], ["i", "ī"], ["ī", "i"], ["ī", "ī"]],
    "ū": [["u", "u"], ["u", "ū"], ["ū", "u"], ["ū", "ū"]],
    "e": [["a", "i"], ["a", "ī"], ["ā", "i"], ["ā", "ī"]],
    "o": [["a", "u"], ["a", "ū"], ["ā", "u"], ["ā", "ū"]],
  };
  const FUSE2 = {
    ai: [["a", "e"], ["ā", "e"], ["a", "ai"], ["ā", "ai"]],
    au: [["a", "o"], ["ā", "o"], ["a", "au"], ["ā", "au"]],
    ar: [["a", "ṛ"], ["ā", "ṛ"]],
  };
  const VOWEL = /^[aāiīuūṛṝeo]/;

  function splitsOf(s) {
    const out = [];
    for (let i = 2; i <= s.length - 2; i++) {
      const L = s.slice(0, i), R = s.slice(i);
      // 모음과 모음이 그대로 맞닿는 자리는 없다(반드시 융합한다) → 그런 자리는 그대로 자르지 않는다
      if (!(/[aāiīuūṛṝeo]$/.test(L) && VOWEL.test(R))) out.push([L, R, ""]);
      // 앞말 끝의 자음·visarga sandhi 되돌리기 (dharmo|rakṣati → dharmaḥ)
      for (const [l2, why] of sandhiCandidates(L)) if (!/^-[aā] /.test(why)) out.push([l2, R, why]);
      if (/^ch/.test(R)) out.push([L.replace(/c$/, "t"), "ś" + R.slice(2), "-c ch- → -t ś-"]);
      const v = s[i - 1];
      if (FUSE[v]) for (const [x, y] of FUSE[v]) out.push([s.slice(0, i - 1) + x, y + R, v + " → " + x + " + " + y]);
      const v2 = s.slice(i - 2, i);
      if (FUSE2[v2] && i >= 3) for (const [x, y] of FUSE2[v2]) out.push([s.slice(0, i - 2) + x, y + R, v2 + " → " + x + " + " + y]);
      if (v === "y" && VOWEL.test(R)) for (const x of ["i", "ī"]) out.push([s.slice(0, i - 1) + x, R, "y → " + x]);
      if (v === "v" && VOWEL.test(R)) for (const x of ["u", "ū"]) out.push([s.slice(0, i - 1) + x, R, "v → " + x]);
      if (/^['’]/.test(R)) out.push([L.replace(/o$/, "aḥ"), "a" + R.slice(1), "-o ' → -aḥ a-"]);
    }
    return out.filter(([l, r]) => l.length >= 2 && r.length >= 2);
  }

  // 그 형태가 역색인에 있는가. loose면 구별 부호 차이를 눈감는다.
  // 0 = 없음, 1 = 호격·복합어 앞형으로만 있음(어간 꼴), 2 = 그 밖의 분석이 있음
  async function isWord(form, loose) {
    const key = norm(form);
    if (key.length < 2) return 0;
    const d = await get(H.formsPath(key));
    const list = ((d && d[key]) || []).filter((a) => loose || fold(a[0]) === fold(form));
    if (!list.length) return 0;
    const real = list.some((a) => a[2].split(" ").some((c) => !(/^[mnfx]V/.test(c) || c === "Ciic" || c === "Ciiv")));
    return real ? 2 : 1;
  }

  // → [{parts: [형태…], why: [되돌린 규칙…]}]
  async function decompose(s, depth, loose, memo) {
    const mk = s + "|" + depth;
    if (memo.has(mk)) return memo.get(mk);
    const p = (async () => {
      const q = await isWord(s, loose);
      if (q) return [{ parts: [s], why: [], bareEnd: q === 1 }];
      if (depth === 0 || s.length < 4 || s.length > 48) return [];
      const cands = splitsOf(s);
      const okL = await Promise.all(cands.map(([l]) => isWord(l, loose)));
      const out = [];
      await Promise.all(cands.map(async ([l, r, why], k) => {
        if (!okL[k]) return;
        for (const tail of await decompose(r, depth - 1, loose, memo)) {
          // 융합을 되돌려 얻은 앞말이 어간 꼴뿐이면(vedana + asti) 실제 활용형(vedanā)보다 덜 그럴듯하다
          out.push({ parts: [l, ...tail.parts], why: (why ? [why] : []).concat(tail.why), bareEnd: tail.bareEnd,
            weak: (tail.weak || 0) + (why && okL[k] === 1 ? 1 : 0) });
        }
      }));
      return out;
    })();
    memo.set(mk, p);
    return p;
  }

  // 적게 나눈 것, 조각이 고르게 긴 것, 글자를 덜 바꾼 것을 앞에 둔다.
  const COMMON = new Set(["eva", "iva", "iti", "api", "ca", "na", "asti", "atra", "iha", "tu", "hi", "atha", "eṣa", "ayam", "idam"]);
  function rankSplits(list) {
    const seen = new Set();
    const uniq = list.filter((c) => { const k = c.parts.join("+"); if (seen.has(k)) return false; seen.add(k); return true; });
    // 맨 뒷말이 호격·어간 꼴뿐이면(rājaḥ + vāca) 문장 속 단어로는 덜 그럴듯하다
    const score = (c) => -c.parts.length * 1000 + c.parts.reduce((a, x) => a + x.length * x.length, 0) +
      Math.min(...c.parts.map((x) => x.length)) * 20 - c.why.length * 15 - (c.bareEnd ? 300 : 0) - (c.weak || 0) * 60 +
      c.parts.filter((x) => COMMON.has(x)).length * 40;
    const fewest = Math.min(...uniq.map((c) => c.parts.length));
    return uniq.filter((c) => c.parts.length === fewest).sort((a, b) => score(b) - score(a));
  }

  async function analyzeSkt(raw) {
    const iast = window.Translit.toIAST(raw).normalize("NFC");
    const tryOne = async (form) => {
      const key = norm(form);
      if (!key) return null;
      const [fd, info] = await Promise.all([H.formsMeta ? get(H.formsPath(key)) : null, lookup(key, form)]);
      const list = fd && fd[key] ? H.pickAnalyses(fd[key], form) : [];
      // 표제어 자신의 명사 분석(어간 = 형태)은 풀이가 대신한다
      const groups = H.groupAnalyses(list).filter((g) => !(g.nominal && !g.gloss && norm(g.stem) === key && info.exists));
      // 어근 먼저, 그다음 어간이 긴 것(덜 깎인 분석: śruta 가 śrut 보다 앞)
      groups.sort((a, b) => (b.isRoot - a.isRoot) || (b.stem.length - a.stem.length));
      return info.exists || groups.length ? { form, key, info, groups } : null;
    };
    let res = await tryOne(iast);
    let guess = "";
    if (!res) {
      for (const [cand, why] of sandhiCandidates(iast)) {
        res = await tryOne(cand);
        if (res) { guess = why; break; }
      }
    }
    let splits = [];
    if (!res) {
      // 단어 전체의 어말 sandhi를 먼저 되돌린 꼴도 함께 나눠 본다 (…ātmabhāvo → …ātmabhāvaḥ)
      const lower = iast.toLowerCase();
      const wholes = [[lower, ""]].concat(sandhiCandidates(lower).filter(([, why]) => !/^-[aā] /.test(why)));
      for (const loose of [false, true]) {
        const memo = new Map();
        const all = (await Promise.all(wholes.map(async ([w, why]) =>
          (await decompose(w, 2, loose, memo)).map((c) => ({ ...c, why: c.why.concat(why ? [why] : []) }))))).flat();
        if (!all.length) continue;
        const found = rankSplits(all).slice(0, 3);
        splits = await Promise.all(found.map(async (c) => ({
          why: c.why,
          parts: await Promise.all(c.parts.map(async (p, k) => ({ form: p, last: k === c.parts.length - 1, res: await tryOne(p) }))),
        })));
        break;
      }
    }
    return { raw, shown: iast, res, guess, splits };
  }

  async function renderSkt(text) {
    const parts = text.split(/([\s,;:!?()\[\]"“”‘|।॥.\-–—\/]+)/);
    const toks = [];
    for (let i = 0; i < parts.length; i++) {
      if (i % 2) { if (/[|।॥.\/]/.test(parts[i])) toks.push({ sep: parts[i].trim() }); }
      else if (parts[i]) toks.push({ raw: parts[i] });
    }
    const words = toks.filter((t) => t.raw);
    const results = await Promise.all(words.map((t) => analyzeSkt(t.raw)));
    words.forEach((t, i) => (t.r = results[i]));
    // 어간 풀이: 단어마다 앞의 세 어간까지
    const allGroups = results.flatMap((r) => (r.res ? r.res.groups.slice(0, 3) : [])
      .concat(r.splits.flatMap((c) => c.parts.flatMap((p) => (p.res ? p.res.groups.slice(0, 2) : [])))));
    await Promise.all(allGroups.map(async (g) => { g.info = await lookup(norm(g.stem), g.stem); }));
    const groupRow = (g) => {
      const row = el("div", "row");
      row.append(dictLink(g.stem, (g.isRoot ? "√" : "") + g.stem));
      if (g.gloss) row.append(el("span", "gloss", " (" + g.gloss + ")"));
      row.append(" 의 " + g.forms.map(([f, codes]) => (g.forms.length > 1 ? f + ": " : "") + H.describeCodes(codes)).join(" / "));
      if (g.info) glossLines(row, g.info);
      return row;
    };

    const line = $("line"), out = $("out");
    let n = 0;
    for (const t of toks) {
      if (t.sep) { line.append(el("span", "sep", t.sep)); continue; }
      const r = t.r, id = "w" + n++;
      const chip = el("span", "tok" + (r.res ? (r.guess ? " guess" : "") : r.splits.length ? " guess" : " unk"),
        r.splits.length ? r.splits[0].parts.map((p) => p.form).join("·") : r.shown);
      const box = el("div", "word");
      box.id = id;
      chip.onclick = () => focusWord(id, chip);
      line.append(chip);
      const h = el("h3", null, r.shown);
      if (r.guess) h.append(el("span", "tag", "sandhi 복원 추정: " + r.res.form + " (" + r.guess + ")"));
      box.append(h);
      if (!r.res && r.splits.length) {
        h.append(el("span", "tag", "sandhi·복합어 분해 추정"));
        r.splits.forEach((c, ci) => {
          const cand = el("div", "cand");
          const head = el("div", "cand-head", (r.splits.length > 1 ? "후보 " + (ci + 1) + ": " : "") + c.parts.map((p) => p.form).join(" + "));
          if (c.why.length) head.append(el("small", null, "  (" + c.why.join(", ") + ")"));
          cand.append(head);
          const body = el("div", "cand-body");
          if (ci > 0) body.hidden = true;
          for (const p of c.parts) {
            if (!p.res) { body.append(el("div", "row", p.form)); continue; }
            // 뒷말이 아닌 조각이 어간 그대로면 복합어의 앞말로 본다
            const stemLike = !p.last && p.res.groups.find((g) => !g.isRoot && fold(g.stem) === fold(p.form));
            if (p.res.info.exists || stemLike) {
              const row = el("div", "row");
              row.append(dictLink(p.res.form), !p.last ? " — 복합어 앞말(어간)" : " — 표제어");
              glossLines(row, p.res.info.exists ? p.res.info : (stemLike.info || { glosses: [] }));
              body.append(row);
              if (stemLike) continue;
            }
            p.res.groups.slice(0, 2).forEach((g) => body.append(groupRow(g)));
          }
          if (ci > 0) head.onclick = () => (body.hidden = !body.hidden);
          cand.append(body);
          box.append(cand);
        });
      } else if (!r.res) {
        box.append(el("div", "none", "표제어도 활용형도 찾지 못했습니다. sandhi로 붙은 단어이거나 복합어일 수 있습니다."));
        const a = dictLink(r.shown, "사전에서 비슷한 표제어 찾기");
        box.append(a);
      } else {
        if (r.res.info.exists) {
          const row = el("div", "row");
          row.append(dictLink(r.res.form), " — 표제어");
          glossLines(row, r.res.info);
          box.append(row);
        }
        r.res.groups.forEach((g, i) => {
          const row = groupRow(g);
          if (i >= 3) row.hidden = true;
          box.append(row);
        });
        if (r.res.groups.length > 3) {
          const more = el("a", "more-eq", "다른 분석 " + (r.res.groups.length - 3) + "개 보기");
          more.onclick = () => { box.querySelectorAll(".row[hidden]").forEach((x) => (x.hidden = false)); more.remove(); };
          box.append(more);
        }
      }
      out.append(box);
    }
  }

  // ── 티벳어 ───────────────────────────────────────────────────────
  const MAXLEN = 10;
  const PARTICLE = /'(i|o|u|ang|am)$/;
  const PARTICLE_KO = { "'i": "속격 조사", "'o": "종결 조사", "'u": "지소 접미", "'ang": "~도", "'am": "~인가/또는", s: "구격·행위자 조사", r: "여·처격 조사" };

  // 마지막 음절에서 조사를 뗀 후보: [바뀐 음절, 떼어 낸 조사]
  function stripLast(syl) {
    const out = [];
    const m = syl.match(PARTICLE);
    if (m) out.push([syl.slice(0, m.index), "'" + m[1]]);
    // pas·par·bas·bar·pos…: 열린 음절 + s/r. 그 자체가 조사인 음절(kyis, nas, las, dus …)은 건드리지 않는다.
    if (/^(p|b|m)[aoe][sr]$/.test(syl)) out.push([syl.slice(0, -1), syl.slice(-1)]);
    return out;
  }

  async function renderTib(text) {
    let units;
    if (window.Tib.isTibetan(text)) {
      units = window.Tib.syllables(text);
    } else {
      units = text.split(/\s+/).filter(Boolean).map((w) => (/^[\/|.,;:!?()\[\]]+$/.test(w) ? { sep: w } : { w: w.replace(/[\/|,;:!?()\[\]]+$/g, ""), raw: "" }));
    }
    for (const u of units) if (u.w) u.k = norm(u.w);
    // 필요한 표제어 묶음을 한꺼번에 받는다 (음절 하나에 조각 하나)
    const firsts = new Set();
    for (const u of units) if (u.k) { firsts.add(u.k); for (const [s] of stripLast(u.k)) firsts.add(s); }
    const sets = new Map();
    await Promise.all([...firsts].map(async (f) => {
      const d = await get(H.tibhwPath(f));
      sets.set(f, new Set((d && d[f]) || []));
    }));
    const has = (phrase) => { const s = sets.get(phrase.split(" ", 1)[0]); return !!s && s.has(phrase); };

    // 최장일치
    const toks = [];
    let i = 0;
    while (i < units.length) {
      if (units[i].sep) { toks.push({ sep: units[i].sep }); i++; continue; }
      let run = 0;
      while (i + run < units.length && !units[i + run].sep) run++;
      let found = null;
      for (let L = Math.min(MAXLEN, run); L >= 1 && !found; L--) {
        const ks = units.slice(i, i + L).map((u) => u.k);
        const phrase = ks.join(" ");
        if (has(phrase)) { found = { L, key: phrase, particle: "" }; break; }
        for (const [s, p] of stripLast(ks[L - 1])) {
          const ph = ks.slice(0, L - 1).concat(s).join(" ");
          if (has(ph)) { found = { L, key: ph, particle: p }; break; }
        }
      }
      const L = found ? found.L : 1;
      const us = units.slice(i, i + L);
      // 길게 묶인 단위 안의 더 짧은 표제어들 (최장일치가 지나치게 묶었을 때 참고)
      const parts = [];
      if (L > 1) {
        let j = 0;
        while (j < L) {
          let hit = 0;
          for (let M = Math.min(L - 1, L - j); M >= 1 && !hit; M--) if (has(us.slice(j, j + M).map((u) => u.k).join(" "))) hit = M;
          if (hit) parts.push(us.slice(j, j + hit).map((u) => u.k).join(" "));
          j += hit || 1;
        }
      }
      toks.push({
        parts,
        wylie: us.map((u) => u.w).join(" "),
        bo: us.every((u) => u.raw) ? us.map((u) => u.raw).join("་") : "",
        key: found && found.key, particle: found ? found.particle : "",
      });
      i += L;
    }
    const keys = [...new Set(toks.filter((t) => t.key).map((t) => t.key))];
    const infos = new Map();
    await Promise.all(keys.map(async (k) => infos.set(k, await lookup(k))));

    const line = $("line"), out = $("out");
    let n = 0;
    for (const t of toks) {
      if (t.sep) { line.append(el("span", "sep", t.sep === "\n" ? "↵" : t.sep)); continue; }
      const id = "w" + n++;
      const chip = el("span", "tok" + (t.key ? "" : " unk"), t.bo || t.wylie);
      const box = el("div", "word");
      box.id = id;
      chip.onclick = () => focusWord(id, chip);
      line.append(chip);
      const h = el("h3", null, t.bo || t.wylie);
      if (t.bo) h.append(el("small", null, t.wylie));
      box.append(h);
      if (!t.key) {
        box.append(el("div", "none", "사전 표제어에 없는 음절입니다."));
      } else {
        const row = el("div", "row");
        row.append(dictLink(t.key));
        if (t.particle) row.append(" + " + t.particle + " (" + (PARTICLE_KO[t.particle] || "조사") + ")");
        glossLines(row, infos.get(t.key));
        box.append(row);
        if (t.parts.length > 1) {
          const sub = el("div", "row sub", "더 짧게 나누면: ");
          t.parts.forEach((p, k) => { if (k) sub.append(" · "); sub.append(dictLink(p)); });
          box.append(sub);
        }
      }
      out.append(box);
    }
  }

  function focusWord(id, chip) {
    document.querySelectorAll(".tok.on, .word.on").forEach((x) => x.classList.remove("on"));
    chip.classList.add("on");
    const box = $(id);
    box.classList.add("on");
    box.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // ── 언어 판별 ────────────────────────────────────────────────────
  function detect(text) {
    if (window.Tib.isTibetan(text)) return "bo";
    if (/[\u0900-\u097f]/.test(text) || /[āīūṛṝḷṃḥśṣṭḍṇñṅ]/i.test(text)) return "sa";
    const w = text.toLowerCase().split(/\s+/);
    const tib = w.filter((x) => /^(kyi|gyi|gi|yi|kyis|gyis|gis|dang|nas|las|la|ni|du|tu|su|pa|ba|po|mo|de|'di|rnams|kyang|yang)$/.test(x) ||
      /'|^(rgy|bzh|brg|bsg|gsh|mkh|dby|sny|tsh|zh)|ng$/.test(x)).length;
    return tib >= Math.max(2, w.length / 3) ? "bo" : "sa";
  }

  const current = { text: "" };
  let token = 0;
  async function run() {
    const text = $("text").value.trim();
    const my = ++token;
    current.text = text;
    $("line").textContent = "";
    $("out").textContent = "";
    $("line").hidden = !text;
    $("perf").hidden = true;
    if (!text) return;
    const choice = document.querySelector('input[name="lang"]:checked').value;
    const lang = choice === "auto" ? detect(text) : choice;
    stat = { n: 0, bytes: 0, t0: performance.now() };
    $("out").textContent = "분석 중…";
    $("out").textContent = "";
    await (lang === "bo" ? renderTib(text) : renderSkt(text));
    if (my !== token) return;
    const p = $("perf");
    p.hidden = false;
    p.textContent = (lang === "bo" ? "티벳어" : "산스크리트") + "로 분석 · " + Math.round(performance.now() - stat.t0) + "ms · 요청 " +
      stat.n + "회 · " + (stat.bytes / 1024).toFixed(1) + "KB";
  }

  async function main() {
    await H.init();
    $("run").onclick = run;
    $("text").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) run(); });
    document.querySelectorAll(".samples a").forEach((a) => (a.onclick = () => { $("text").value = a.dataset.s; run(); }));
    const init = new URLSearchParams(location.search).get("t");
    if (init) { $("text").value = init; run(); }
  }
  main().catch((e) => { $("out").textContent = "데이터를 불러오지 못했습니다: " + e.message; });
})();
