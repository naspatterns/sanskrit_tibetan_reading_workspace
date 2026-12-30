// 사전 화면(app.js)과 문장 분석기(reader.js)가 함께 쓰는 부분.
// 조각 번호 = FNV-1a 32bit(정규화 표제어 UTF-8) mod N  (scripts/build_shards.py, build_forms.py와 동일)
// window.Hamsa
(function () {
  "use strict";
  // 데이터는 별도 저장소(naspatterns/sanskrit_tibetan_reading_workspace_data)의 GitHub Pages에서 받는다. 같은 출처라 CORS가 필요 없다.
  // 로컬에서는 docs/data (build/shards-v2 로 가는 링크)를 쓴다.
  const DATA = /\.github\.io$/.test(location.hostname) ? "/sanskrit_tibetan_reading_workspace_data/data/" : "data/";
  const cache = new Map();
  const H = { DATA, meta: null, formsMeta: null };

  // 티벳 문자는 와일리로 바꾼 뒤 정규화한다.
  H.normalize = (s) => {
    s = s || "";
    if (window.Tib && window.Tib.isTibetan(s)) s = window.Tib.toWylie(s).replace(/\s*\/\s*/g, " ").trim();
    return window.Translit.normalizeHeadword(s);
  };

  H.fnv1a = (s) => {
    let h = 0x811c9dc5;
    for (const b of new TextEncoder().encode(s)) {
      h ^= b;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  };

  // gzip JSON 한 조각을 받아 푼다. {data, bytes, ms, cached}
  H.fetchGz = async (path) => {
    if (cache.has(path)) return { data: await cache.get(path), bytes: 0, ms: 0, cached: true };
    const t0 = performance.now();
    let bytes = 0;
    const p = (async () => {
      const resp = await fetch(DATA + path);
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(path + " → " + resp.status);
      const buf = await resp.arrayBuffer();
      bytes = buf.byteLength;
      const u8 = new Uint8Array(buf);
      let text;
      if (u8[0] === 0x1f && u8[1] === 0x8b) {
        const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
        text = await new Response(stream).text();
      } else {
        text = new TextDecoder().decode(u8); // 서버가 이미 풀어서 준 경우
      }
      return JSON.parse(text);
    })();
    cache.set(path, p); // 같은 조각을 동시에 여러 번 청하지 않도록 약속을 넣어 둔다
    const data = await p;
    return { data, bytes, ms: performance.now() - t0 };
  };

  H.init = async () => {
    H.meta = await (await fetch(DATA + "meta.json")).json();
    H.formsMeta = await fetch(DATA + "forms.json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
  };

  const hex4 = (n) => n.toString(16).padStart(4, "0");
  H.shardPath = (layer, norm) => layer + "/" + hex4(H.fnv1a(norm) % H.meta.stats.n_shards[layer]) + ".json.gz";
  H.formsPath = (norm) =>
    "forms/" + hex4(H.fnv1a(norm.slice(0, H.formsMeta.prefix_len)) % H.formsMeta.n_shards) + ".json.gz";
  H.declPath = (norm) => "decl/" + hex4(H.fnv1a(norm) % H.formsMeta.decl_shards) + ".json.gz";
  H.tibhwPath = (firstSyl) => "tibhw/" + hex4(H.fnv1a(firstSyl) % H.meta.stats.tibhw_shards) + ".json.gz";

  // ── 활용형 분석 코드 풀이 ────────────────────────────────────────
  const G_KO = { m: "남성", n: "중성", f: "여성", x: "" };
  const C_KO = { N: "주격", V: "호격", A: "대격", I: "구격", D: "여격", B: "탈격", G: "속격", L: "처격" };
  const N_KO = { s: "단수", d: "양수", p: "복수", "?": "" };
  const PADA_KO = { P: "능동태(parasmai)", A: "중간태(ātmane)", K: "수동태(karmaṇi)" };
  const CJ_KO = { c: "사역 ", i: "강의 ", d: "희구 " };
  const X_KO = {
    Xinf: "부정사(tumun)", Xabs: "절대사(ktvā/lyap)", Xper: "우설 완료의 앞부분",
    Uind: "불변화사(부사)", Uinterj: "감탄사", Uparti: "불변화사(조사)", Uprep: "전치사", Uconj: "접속사",
    Utasil: "-tas 부사", Uavya: "불변화 복합어(avyayībhāva)의 뒷말", Ciic: "복합어 앞형", Ciiv: "cvi 형(kṛ·bhū 앞)",
  };

  // "mGs nGs mAp" → "남성·중성 속격 단수, 남성 대격 복수"
  H.describeCodes = (codes) => {
    const nom = new Map(), verb = [];
    for (const c of codes.split(" ")) {
      if (c[0] === "v") {
        verb.push((CJ_KO[c[5]] || "") + H.formsMeta.lakaras[parseInt(c[1], 36)] + " " + PADA_KO[c[2]] + " " + c[3] + "인칭 " + N_KO[c[4]]);
      } else if (c[0] === "X" || c[0] === "U" || c[0] === "C") {
        const k = c[0] === "X" ? c.slice(0, 4) : c;
        verb.push((c[0] === "X" ? CJ_KO[c[4]] || "" : "") + (X_KO[k] || k));
      } else {
        const key = c[1] + c[2];
        if (!nom.has(key)) nom.set(key, []);
        nom.get(key).push(G_KO[c[0]]);
      }
    }
    // 성·수가 같은 격끼리 합친다: "중성 주격·호격·대격 복수"
    const merged = new Map();
    for (const c of "NVAIDBGL") for (const n of "sdp?") {
      const gs = nom.get(c + n);
      if (!gs) continue;
      const g = ["남성", "중성", "여성"].filter((x) => gs.includes(x)).join("·");
      const key = g + "|" + n;
      if (!merged.has(key)) merged.set(key, { g, n, cases: [] });
      merged.get(key).cases.push(C_KO[c]);
    }
    const parts = [...merged.values()].map((m) => [m.g, m.cases.join("·"), N_KO[m.n]].filter(Boolean).join(" "));
    return parts.concat(verb).join(", ");
  };

  // 사용자가 구별 부호까지 입력했으면 그 형태와 정확히 같은 분석만 남긴다.
  H.pickAnalyses = (list, raw) => {
    const typed = window.Translit.toIAST(raw.trim()).normalize("NFC").toLowerCase();
    const exact = list.filter((a) => a[0].normalize("NFC").toLowerCase() === typed);
    return exact.length ? exact : list;
  };

  // 분석 목록을 어간별로 묶는다 → [{stem, gloss, isRoot, forms: [[형태, 코드]]}]
  H.groupAnalyses = (list) => {
    const byStem = new Map();
    for (const [form, stem, codes, gloss] of list) {
      const key = stem + "|" + (gloss || "");
      if (!byStem.has(key)) byStem.set(key, { stem: stem.replace(/_\d+$/, ""), gloss, isRoot: "vX".includes(codes[0]), nominal: /^[mnfx]/.test(codes), forms: [] });
      byStem.get(key).forms.push([form, codes]);
    }
    return [...byStem.values()];
  };

  window.Hamsa = H;
})();
