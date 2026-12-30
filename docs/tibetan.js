// 티벳 문자(유니코드) → 와일리(EWTS) 변환. 사전 표제어 키가 와일리이므로 입력을 와일리로 맞춘다.
// 표준 철자의 음절을 대상으로 한다(산스크리트 음사의 특수 결합은 근사).
// window.Tib = { isTibetan, toWylie, syllables }
(function () {
  "use strict";
  const BASE = {
    0x0f40: "k", 0x0f41: "kh", 0x0f42: "g", 0x0f43: "gh", 0x0f44: "ng", 0x0f45: "c", 0x0f46: "ch", 0x0f47: "j",
    0x0f49: "ny", 0x0f4a: "T", 0x0f4b: "Th", 0x0f4c: "D", 0x0f4d: "Dh", 0x0f4e: "N", 0x0f4f: "t", 0x0f50: "th",
    0x0f51: "d", 0x0f52: "dh", 0x0f53: "n", 0x0f54: "p", 0x0f55: "ph", 0x0f56: "b", 0x0f57: "bh", 0x0f58: "m",
    0x0f59: "ts", 0x0f5a: "tsh", 0x0f5b: "dz", 0x0f5c: "dzh", 0x0f5d: "w", 0x0f5e: "zh", 0x0f5f: "z", 0x0f60: "'",
    0x0f61: "y", 0x0f62: "r", 0x0f63: "l", 0x0f64: "sh", 0x0f65: "Sh", 0x0f66: "s", 0x0f67: "h", 0x0f68: "",
    0x0f69: "kSh", 0x0f6a: "r",
  };
  const VOWEL = {
    0x0f71: "A", 0x0f72: "i", 0x0f73: "I", 0x0f74: "u", 0x0f75: "U", 0x0f7a: "e", 0x0f7b: "ai", 0x0f7c: "o",
    0x0f7d: "au", 0x0f80: "-i",
  };
  const FINAL = { 0x0f7e: "M", 0x0f7f: "H", 0x0f83: "~M", 0x0f82: "~M`" };
  const SUBJ = (cp) => {
    if (cp === 0x0fba) return "w";
    if (cp === 0x0fbb) return "y";
    if (cp === 0x0fbc) return "r";
    if (cp >= 0x0f90 && cp <= 0x0fb9) return BASE[cp - 0x50];
    return undefined;
  };
  const PREFIX = new Set(["g", "d", "b", "m", "'"]);
  const SUFFIX = new Set(["g", "ng", "d", "n", "b", "m", "'", "r", "l", "s"]);

  const isTibetan = (s) => /[\u0f40-\u0fbc]/.test(s || "");

  // 한 음절(tsheg 사이) → 와일리
  function syllableToWylie(syl) {
    const stacks = []; // {cons: [..], vowel: "", final: "", stacked: bool}
    let cur = null;
    for (const ch of syl) {
      const cp = ch.codePointAt(0);
      if (cp in BASE) {
        cur = { cons: [BASE[cp]], vowel: "", final: "", stacked: false, carrier: cp === 0x0f68 };
        stacks.push(cur);
      } else if (SUBJ(cp) !== undefined && cur) {
        cur.cons.push(SUBJ(cp));
        cur.stacked = true;
      } else if (cp in VOWEL && cur) {
        cur.vowel += VOWEL[cp];
      } else if (cp in FINAL && cur) {
        cur.final += FINAL[cp];
      } else if (cp >= 0x0f20 && cp <= 0x0f29) {
        stacks.push({ cons: [String(cp - 0x0f20)], vowel: "", final: "", digit: true });
        cur = null;
      }
    }
    if (!stacks.length) return "";
    if (stacks.some((s) => s.digit)) return stacks.map((s) => s.cons[0]).join("");
    // 음절 끝에 붙은 조사 'i 'o 'u 'ang 'am 은 떼어 두었다가 뒤에 붙인다 (པའི = pa + 'i)
    let tail = "";
    const plain = (s, c) => s.cons.length === 1 && s.cons[0] === c && !s.vowel && !s.stacked;
    const n0 = stacks.length;
    if (n0 >= 2 && stacks[n0 - 1].cons.join("") === "'" && /^[iou]$/.test(stacks[n0 - 1].vowel)) {
      tail = "'" + stacks.pop().vowel;
    } else if (n0 >= 3 && plain(stacks[n0 - 2], "'") && (plain(stacks[n0 - 1], "ng") || plain(stacks[n0 - 1], "m"))) {
      tail = "'a" + stacks.pop().cons[0];
      stacks.pop();
    }
    // 기본자(뿌리 글자) 찾기: 모음 기호나 겹글자가 있으면 그것, 없으면 글자 수로 판단
    let root = stacks.findIndex((s) => s.vowel || s.stacked || s.carrier);
    if (root < 0 && tail) root = stacks.length - 1; // 조사 앞은 열린 음절: དགའང = dga + 'ang
    if (root < 0) {
      const n = stacks.length;
      const c = stacks.map((s) => s.cons[0]);
      if (n <= 2) root = 0;
      else if (n === 3) {
        const prefixed = PREFIX.has(c[0]) && SUFFIX.has(c[2]);
        // དགས(dags)·མངས(mangs)처럼 둘째가 받침, 셋째가 덧받침 s인 경우
        const secondSuffix = c[2] === "s" && ["g", "ng", "b", "m"].includes(c[1]) && c[0] !== "'";
        root = prefixed && !secondSuffix ? 1 : 0;
      } else root = 1;
    }
    let out = "";
    stacks.forEach((s, i) => {
      let w = s.cons.join("");
      if (i === root) w += s.vowel || "a";
      else w += s.vowel;
      w += s.final;
      // 앞글자 g + 기본자 y 는 gy(ག+ྱ)와 구별해 g.y 로 쓴다
      if (i === root && i > 0 && stacks[i - 1].cons.join("") === "g" && s.cons[0] === "y" && !stacks[i - 1].stacked) out += ".";
      out += w;
    });
    return out + tail;
  }

  // 문자열 → [{w: 와일리 음절, raw: 원문 음절} | {sep: 구두점}]
  function syllables(text) {
    const out = [];
    const re = /([\u0f40-\u0fbc\u0f20-\u0f29\u0f71-\u0f84]+)|([\u0f0d-\u0f14\u0f04-\u0f0a\u0f3a-\u0f3d།༎\n]+)/g;
    let m;
    while ((m = re.exec(text))) {
      if (m[1]) {
        const w = syllableToWylie(m[1]);
        if (w) out.push({ w, raw: m[1] });
      } else out.push({ sep: m[2].trim() || "\n" });
    }
    return out;
  }

  function toWylie(text) {
    return syllables(text).map((x) => (x.sep ? "/" : x.w)).join(" ").replace(/\s*\/\s*/g, " / ").trim();
  }

  window.Tib = { isTibetan, toWylie, syllables, syllableToWylie };
})();
