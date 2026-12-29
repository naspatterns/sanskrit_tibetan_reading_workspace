#!/usr/bin/env python3
"""v2 시제품: 활용형 → 어간 역색인 (forms 층).

Heritage 곡용표(명사·형용사)와 JNU Tiṅanta(동사 활용표)를 뒤집어
"이 형태는 어느 어간의 무슨 성·격·수(또는 시제·인칭·수)인가"를 찾는 색인을 만든다.

조각 번호 = FNV-1a(정규화 형태의 앞 PREFIX_LEN 글자) mod N
  → 같은 어간의 활용형이 한 조각에 모여 압축이 잘 되고, 한 번의 요청으로 찾는다.
조각 내용: { 정규화형태: [[형태(IAST), 어간(IAST), "분석코드 …", 풀이?], …] }

분석 코드
  명사류  <성><격><수>   성 m n f x(불명)  격 N V A I D B G L (B=탈격)  수 s d p ?(불명)
  동사    v<시제><태><인칭><수>   시제 0-9 = LAKARAS 순서, 태 P/A, 인칭 3 2 1

곡용표는 dict.sqlite의 평문이 아니라 Apple 번들 원본(HTML 표)을 직접 읽는다. 평문에서는 한 칸에
이형이 둘 있을 때 단수/양수/복수를 가릴 수 없지만, 원본에는 칸(<td>) 구조가 남아 있다.
영어 표기판에 없는 어간만 산스크리트 표기판(dict.sqlite 평문)에서 보충하며, 그 경우에 한해
형태가 3개가 아닌 줄의 수는 '?'로 둔다.

함께 만드는 것: decl/ 층 — 어간별 구조화된 곡용표 (화면의 격×수 표가 이것을 쓴다)
  { 정규화어간: [[성, 어간, [8격 × [단수[], 양수[], 복수[]]], 덧붙임], …] }

    python3 scripts/build_forms.py
"""
from __future__ import annotations

import gzip
import json
import re
import shutil
import sqlite3
import sys
import time
import os
import unicodedata
import zlib
from collections import Counter, defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from transliterate import devanagari_to_iast, slp1_to_iast  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
DICT_DB = ROOT / "build" / "dict.sqlite"
OUT = ROOT / "build" / "shards-v2"
DATA_ROOT = Path(os.environ.get("HAMSA_DATA", "/Volumes/Extreme SSD/haMsa"))
HERITAGE = DATA_ROOT / "Sanskrit_Tibetan_Dictionaries/_CONSOLIDATED/Sanskrit/Heritage-du-Sanskrit"
DECL_SHARDS = 4096

PREFIX_LEN = 5
N_SHARDS = 8192

CASES = ["Nominative", "Vocative", "Accusative", "Instrumental", "Dative", "Ablative",
         "Genitive", "Locative"]
CASE_CODE = "NVAIDBGL"
STOP = CASES + ["Compound", "Adverb", "••"]
GENDER_CODE = {"Mas": "m", "Neu": "n", "Fem": "f"}
# 산스크리트 표기판(-ss): 영어 표기판에 없는 어간만 보충하는 데 쓴다
SS_CASES = ["प्रथमा", "सम्बोधनम्", "द्वितीया", "तृतीया", "चतुर्थी", "पञ्चमी", "षष्ठी", "सप्तमी"]
SS_STOP = SS_CASES + ["समास", "अव्यय", "••"]
SS_GENDER = {"पुमान्": "m", "स्त्रीः": "f", "नपुंसकम्": "n"}
LAKARAS = ["लट्", "लिट्", "लुट्", "ऌट्", "लोट्", "लङ्", "विधिलिङ्", "आशीर्लिङ्", "लुङ्", "ॡङ्"]
LAKARA_IAST = ["laṭ", "liṭ", "luṭ", "lṛṭ", "loṭ", "laṅ", "vidhiliṅ", "āśīrliṅ", "luṅ", "lṛṅ",
               "leṭ(접속법)", "luṅ 무증음(injunctive)"]   # 코드에서는 36진수 한 글자: 0-9, a, b

# ── Sanskrit Heritage 형태 데이터 (SL_morph.xml.gz, G. Huet, LGPLLR) ──
# https://sanskrit.uohyd.ac.in/SKT/xml.html — 정동사·분사·부정사·절대사·불변화사까지 포함
MORPH_XML = HERITAGE / "morph-SL-3.84" / "SL_morph.xml.gz"
H_CASE = {"nom": "N", "voc": "V", "acc": "A", "ins": "I", "dat": "D", "abl": "B", "gen": "G", "loc": "L"}
H_NUM = {"sg": "s", "du": "d", "pl": "p"}
H_GENDER = {"mas": "m", "neu": "n", "fem": "f", "dei": "x"}
H_PERSON = {"fst": "1", "snd": "2", "trd": "3"}
H_MODE = {"pr": "0", "ip": "4", "op": "6", "im": "5"}
H_TENSE = {"fut": "3", "pef": "2", "prf": "1", "aor": "8", "inj": "b", "cnd": "9", "ben": "7", "subj": "a"}
H_VOICE = {"para": "P", "atma": "A", "pass": "K"}
H_CJ = {"prim": "", "ca": "c", "int": "i", "des": "d"}
H_CJ_KO = {"": "", "c": "사역 ", "i": "강의 ", "d": "희구 "}
H_PART = {"ppp": "과거수동분사", "ppa": "과거능동분사", "ppr": "현재분사", "pprp": "현재수동분사",
          "ppft": "완료분사", "pfut": "미래분사", "pfutp": "미래수동분사(gerundive)"}
H_TOP = re.compile(r"<(pa|v|vu|uf|iip|na)>(.*?)</\1>|<(iic|iiv|avya)/>")
H_TAG = re.compile(r"<(\w+)")


def h_stem(s: str) -> str:
    base, _, hom = s.partition("#")
    return slp1_to_iast(base) + ("_" + hom if hom else "")


def h_form(s: str) -> str:
    """SLP1 → IAST. 자료는 어말 s를 그대로 두므로(aMSas) 통용 표기인 visarga로 바꾼다."""
    if s.endswith("s"):
        s = s[:-1] + "H"
    return slp1_to_iast(s)


def h_na(tags) -> str | None:
    c = next((H_CASE[x] for x in tags if x in H_CASE), None)
    n = next((H_NUM[x] for x in tags if x in H_NUM), None)
    g = next((H_GENDER[x] for x in tags if x in H_GENDER), None)
    return g + c + n if c and n and g else None


def iter_heritage_morph():
    """(형태, 어간, 풀이, 코드, 종류)  종류: n 명사류 / v 정동사 / p 분사 / x 그 밖"""
    with gzip.open(MORPH_XML, "rt", encoding="utf-8") as fh:
        for line in fh:
            if not line.startswith("<f "):
                continue
            m = re.match(r'<f form="([^"]*)">(.*)<s stem="([^"]*)"/>', line)
            if not m:
                continue
            form = h_form(m.group(1))
            stem = h_stem(m.group(3))
            for a in H_TOP.finditer(m.group(2)):
                kind = a.group(1) or a.group(3)
                tags = H_TAG.findall(a.group(2) or "")
                cj = next((H_CJ[x] for x in tags if x in H_CJ), "")
                if kind == "na":
                    code = h_na(tags)
                    if code:
                        yield form, stem, "", code, "n"
                elif kind == "pa":
                    code = h_na(tags)
                    part = next((x for x in tags if x in H_PART), None)
                    if code and part:
                        yield form, stem, H_CJ_KO[cj] + H_PART[part], code, "p"
                elif kind == "v":
                    person = next((H_PERSON[x] for x in tags if x in H_PERSON), None)
                    num = next((H_NUM[x] for x in tags if x in H_NUM), None)
                    if "tp" in tags:
                        after = tags[tags.index("tp") + 1:]
                        lak = next((H_TENSE[x] for x in after if x in H_TENSE), None)
                        voice = next((H_VOICE[x] for x in after if x in H_VOICE), None)
                    elif "prs" in tags:
                        lak = next((H_MODE[x] for x in tags if x in H_MODE), None)
                        voice = next((H_VOICE[x] for x in tags if x in H_VOICE), None)
                    elif "pas" in tags:
                        lak = next((H_MODE[x] for x in tags if x in H_MODE), None)
                        voice = "K"
                    else:
                        lak, voice = None, None
                    if lak and voice and person and num:
                        yield form, stem, "", "v" + lak + voice + person + num + cj, "v"
                elif kind == "vu":
                    iv = next((x for x in tags if x in ("inf", "abs", "per")), None)
                    if iv:
                        yield form, stem, "", "X" + iv + cj, "x"
                elif kind == "uf":
                    sub = next((x for x in tags if x in ("ind", "interj", "parti", "prep", "conj", "tasil")), "ind")
                    yield form, stem, "", "U" + sub, "x"
                elif kind == "iip":
                    part = next((x for x in tags if x in H_PART), None)
                    yield form, stem, H_CJ_KO[cj] + H_PART.get(part, "분사"), "Ciic", "x"
                elif kind in ("iic", "iiv", "avya"):
                    yield form, stem, "", ("U" if kind == "avya" else "C") + kind, "x"
PADA_CODE = {"परस्मै": "P", "आत्मने": "A"}


def fnv1a(s: str) -> int:
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def norm(s: str) -> str:
    """docs/translit.js normalizeHeadword의 IAST 경로와 같다."""
    s = unicodedata.normalize("NFD", s)
    return "".join(c for c in s if not unicodedata.combining(c)).lower().strip()


def decompress_heap(data: bytes) -> str:
    """Apple 사전 Body.data의 연속 zlib 스트림을 모두 풀어 잇는다 (apte/decompile_apple.py와 같은 방식)."""
    chunks, pos, n = [], 0, len(data)
    head = re.compile(rb"\x78[\x01\x9c\xda\x5e]")
    while pos < n:
        m = head.search(data, pos)
        if not m:
            break
        start = m.start()
        d = zlib.decompressobj()
        try:
            chunk = d.decompress(data[start:])
        except zlib.error:
            pos = start + 1
            continue
        if len(chunk) < 50:
            pos = start + 1
            continue
        chunks.append(chunk)
        pos = start + max((n - start) - len(d.unused_data), 1)
    return b"".join(chunks).decode("utf-8", "replace")


ENTRY_RE = re.compile(r"<d:entry\b.*?</d:entry>", re.S)
HEAD_RE = re.compile(r'Declension table of \[<font color="red">(\w+)\.?</font>\]\s*(.*?)</p>', re.S)
ROW_RE = re.compile(r'<tr><td align="center"><font color="blue">(\w+)</font></td>(.*?)</tr>', re.S)
CELL_RE = re.compile(r"<td>(.*?)</td>", re.S)
FORM_RE = re.compile(r'<font color="red">([^<]*)</font>')
TAG_RE = re.compile(r"<[^>]+>")


def iter_bundle_tables():
    """영어 표기 Heritage 번들 → (성, 어간, rows[8][3][형태들], 덧붙임)"""
    for bundle in sorted(HERITAGE.glob("Declension-*san-eng*.dictionary")):
        text = decompress_heap((bundle / "Contents" / "Body.data").read_bytes())
        for m in ENTRY_RE.finditer(text):
            entry = m.group(0)
            h = HEAD_RE.search(entry)
            if not h:
                continue
            stem = TAG_RE.sub("", h.group(2)).strip()
            rows = {}
            for r in ROW_RE.finditer(entry):
                if r.group(1) in CASES:
                    cells = [[f.strip() for f in FORM_RE.findall(c) if f.strip()] for c in CELL_RE.findall(r.group(2))]
                    rows[r.group(1)] = cells
            if len(rows) != 8 or any(len(c) != 3 for c in rows.values()) or not stem:
                yield None
                continue
            tail = entry[entry.rfind("</table>"):]
            extra = " ".join(TAG_RE.sub("", tail).replace("••", " ").split())
            yield h.group(1), stem, [rows[c] for c in CASES], extra


def parse_decl(body: str):
    m = re.search(r"Declension table of \[(\w+)\.?\]\s*(\S+)", body)
    if not m:
        return None
    rows = []
    for c in CASES:
        s = body.find(c, m.start())
        if s < 0:
            return None
        e = len(body)
        for n in STOP:
            p = body.find(n, s + len(c))
            if 0 <= p < e:
                e = p
        rows.append(body[s + len(c):e].split())
    return m.group(1), m.group(2), rows


def parse_decl_ss(body: str):
    m = re.search(r"सुबन्तावली\s*\[([^\]]*)\]\s*(\S+)", body)
    if not m:
        return None
    rows = []
    pos = m.end()
    for c in SS_CASES:
        s = body.find(c, pos)
        if s < 0:
            return None
        e = len(body)
        for n in SS_STOP:
            p = body.find(n, s + len(c))
            if 0 <= p < e:
                e = p
        rows.append(body[s + len(c):e].split())
        pos = s + len(c)
    return m.group(1), m.group(2), rows


def load_root_names(db) -> dict[str, str]:
    """Dhātupāṭha식 어근(गम्लृ, 표지 포함) → 통용 어근(गम्). 출처: Kṛṣṇācārya Dhātupāṭha."""
    mp = {}
    q = ("SELECT e.body FROM entries e JOIN dictionaries d ON d.id = e.dict_id "
         "WHERE d.name = 'dhatupatha-kr.apple'")
    for (body,) in db.execute(q):
        try:
            j = json.loads(body[body.find("{"):])
        except ValueError:
            continue
        plain = j.get("धातुः") or []
        for mula in j.get("मूलधातुः") or []:
            if plain:
                mp.setdefault(mula, plain[0])
    return mp


def main() -> None:
    t0 = time.time()
    db = sqlite3.connect(f"file:{DICT_DB}?mode=ro", uri=True)
    # (정규화형태) -> {(형태, 어간, 풀이): set(코드)}
    index: dict[str, dict[tuple, set]] = defaultdict(lambda: defaultdict(set))
    stats = Counter()

    # ── 명사류: Heritage 곡용표 (원본 번들의 HTML 표) ───────────────
    decl: dict[str, list] = defaultdict(list)   # 정규화어간 -> 구조화된 표
    seen = set()
    for r in iter_bundle_tables():
        if r is None:
            stats["decl_unparsed"] += 1
            continue
        gender, stem, rows, extra = r
        # 분사 표는 어간 뒤에 파생 정보가 붙는다: "goritavyā from gur"
        note = ""
        if " from " in stem:
            stem, src = stem.split(" from ", 1)
            note = "√" + re.sub(r"_\d+$", "", src.strip()) + " 의 분사"
            extra = (note + " · " + extra).strip(" ·")
        stem = stem.strip()
        key = (gender, stem, note, json.dumps(rows, ensure_ascii=False))
        if key in seen:
            continue
        seen.add(key)
        stats["decl_tables"] += 1
        g = GENDER_CODE.get(gender, "x")
        for ci, cells in enumerate(rows):
            if any(len(c) > 1 for c in cells):
                stats["decl_rows_with_alternates"] += 1
            for ni, cell in enumerate(cells):
                for form in cell:
                    form = form.replace("_", "")
                    index[norm(form)][(form, stem, note)].add(g + CASE_CODE[ci] + "sdp"[ni])
                    stats["decl_forms"] += 1
        decl[norm(re.sub(r"_\d+$", "", stem))].append([g, stem, rows, extra])
    seen.clear()

    # 영어 표기판에 없는 어간은 산스크리트 표기판에서 보충
    have = {norm(s) for (_, s, _) in {k for a in index.values() for k in a}}
    q = ("SELECT e.body FROM entries e JOIN dictionaries d ON d.id = e.dict_id "
         "WHERE d.name LIKE 'decl-%-ss.apple'")
    for (body,) in db.execute(q):
        r = parse_decl_ss(body)
        if not r or r[0] not in SS_GENDER:
            continue
        stem = devanagari_to_iast(r[1])
        if norm(stem) in have:
            continue
        key = (r[0], stem, tuple(map(tuple, r[2])))
        if key in seen:
            continue
        seen.add(key)
        stats["decl_tables_from_ss"] += 1
        g = SS_GENDER[r[0]]
        srows = []
        for ci, forms in enumerate(r[2]):
            known = len(forms) == 3
            if not known:
                stats["decl_rows_number_unknown"] += 1
            iforms = [devanagari_to_iast(x) for x in forms]
            # 수를 알면 [단수, 양수, 복수], 모르면 한 칸에 모두 (화면은 칸 하나짜리 줄을 통칸으로 그린다)
            srows.append([[x] for x in iforms] if known else [iforms])
            for ni, f in enumerate(iforms):
                index[norm(f)][(f, stem, "")].add(g + CASE_CODE[ci] + ("sdp"[ni] if known else "?"))
                stats["decl_forms"] += 1
        decl[norm(stem)].append([g, stem, srows, ""])
    seen.clear()

    # ── 동사: JNU Tiṅanta ────────────────────────────────────────────
    q = ("SELECT e.headword, e.body FROM entries e JOIN dictionaries d ON d.id = e.dict_id "
         "WHERE d.name = 'jnu-tinanta.apple'")
    root_names = load_root_names(db)
    jnu_seen = set()
    for hw, body in db.execute(q):
        lines = body.split("\n")
        m = re.match(r"(.*?)\s*\(([^()]*)\)\s*$", lines[0])
        grid = [ln.split() for ln in lines[1:]]
        if not m or len(grid) != 3 or any(len(r) != 3 for r in grid):
            stats["verb_unparsed"] += 1
            continue
        head = m.group(1)
        dhatu = head[len(hw):] if head.startswith(hw) else head
        parts = [p.strip() for p in m.group(2).split(",")]
        if len(parts) < 4 or parts[-1] not in LAKARAS or parts[-2] not in PADA_CODE or not dhatu:
            stats["verb_unparsed"] += 1
            continue
        lak = LAKARAS.index(parts[-1])
        # JNU는 Pāṇini식 표지(anubandha)가 붙은 이름을 쓴다(गम्ऌ). 통용 어근(गम्)으로 바꾸고
        # 원래 이름은 풀이에 남긴다.
        mula = dhatu.replace("ऌ", "लृ").replace("ॢ", "्लृ")
        plain = root_names.get(mula)
        if plain:
            stats["verb_roots_renamed"] += 1
        else:
            plain = dhatu
            stats["verb_roots_kept"] += 1
        stem = devanagari_to_iast(plain)
        gloss = devanagari_to_iast(", ".join(parts[:-2]))
        mula_iast = devanagari_to_iast(dhatu)
        if norm(mula_iast) != norm(stem):
            gloss = "Dhātupāṭha " + mula_iast + " · " + gloss
        stats["verb_tables"] += 1
        for pi, row in enumerate(grid):          # 3인칭, 2인칭, 1인칭 순
            for ni, form in enumerate(row):
                f = devanagari_to_iast(form)
                code = f"v{lak}{PADA_CODE[parts[-2]]}{'321'[pi]}{'sdp'[ni]}"
                index[norm(f)][(f, stem, gloss)].add(code)
                jnu_seen.add((f, norm(stem), code))
                stats["verb_forms"] += 1

    # ── Sanskrit Heritage 형태 데이터: 정동사·분사·부정사·절대사·불변화사 ──
    strong = set()   # 분사 종류가 밝혀진 항목 — 같은 형태·어간의 종류 미상 항목을 대신한다
    h_roots = set()
    if MORPH_XML.exists():
        for f, stem, gloss, code, kind in iter_heritage_morph():
            base = re.sub(r"_\d+$", "", stem)
            if kind == "v":
                h_roots.add(stem)
                if (f, norm(base), code) in jnu_seen:      # JNU 쪽에 뜻·gaṇa가 붙은 같은 분석이 있다
                    stats["h_verb_dup_jnu"] += 1
                    continue
            elif code in ("Ciic", "Ciiv") and norm(f) == norm(base):
                continue                                   # 어간과 같은 복합어 앞형은 정보가 없다
            key = (f, stem, gloss)
            index[norm(f)][key].add(code)
            if kind == "p":
                strong.add(key)
            stats["h_" + {"n": "noun", "v": "verb", "p": "participle", "x": "indecl"}[kind]] += 1
        stats["h_verb_roots"] = len(h_roots)
        # 분사 종류가 밝혀진 분석이 있으면, 같은 (형태, 어간)의 종류 미상 분석에서 겹치는 코드를 뺀다
        for n, analyses in index.items():
            known = defaultdict(set)
            for key in analyses:
                if key in strong:
                    known[key[:2]] |= analyses[key]
            if not known:
                continue
            for key in [k for k in analyses if k not in strong and k[:2] in known]:
                analyses[key] -= known[key[:2]]
                if not analyses[key]:
                    del analyses[key]
    else:
        print(f"(Heritage 형태 데이터 없음: {MORPH_XML})", file=sys.stderr)

    # ── 조각 쓰기 ────────────────────────────────────────────────────
    buckets: dict[int, dict] = defaultdict(dict)
    for key, analyses in index.items():
        items = []
        for (form, stem, gloss), codes in sorted(analyses.items()):
            item = [form, stem, " ".join(sorted(codes))]
            if gloss:
                item.append(gloss)
            items.append(item)
        buckets[fnv1a(key[:PREFIX_LEN]) % N_SHARDS][key] = items
    stats["distinct_forms"] = len(index)
    out = OUT / "forms"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    total = biggest = 0
    for sid, obj in buckets.items():
        raw = json.dumps(dict(sorted(obj.items())), ensure_ascii=False, separators=(",", ":"))
        data = gzip.compress(raw.encode("utf-8"), compresslevel=9, mtime=0)
        (out / f"{sid:04x}.json.gz").write_bytes(data)
        total += len(data)
        biggest = max(biggest, len(data))
    dout = OUT / "decl"
    if dout.exists():
        shutil.rmtree(dout)
    dout.mkdir(parents=True)
    dbuckets: dict[int, dict] = defaultdict(dict)
    for key, tables in decl.items():
        dbuckets[fnv1a(key) % DECL_SHARDS][key] = tables
    dtotal = 0
    for sid, obj in dbuckets.items():
        data = gzip.compress(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
                             compresslevel=9, mtime=0)
        (dout / f"{sid:04x}.json.gz").write_bytes(data)
        dtotal += len(data)
    stats["decl_stems"] = len(decl)
    info = {"prefix_len": PREFIX_LEN, "n_shards": N_SHARDS, "lakaras": LAKARA_IAST,
            "decl_shards": DECL_SHARDS, "decl_bytes": dtotal,
            "stats": dict(stats), "files": len(buckets), "bytes": total, "max_bytes": biggest}
    (OUT / "forms.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(info, ensure_ascii=False, indent=1))
    print(f"files={len(buckets):,} total={total/1e6:.1f}MB avg={total/len(buckets)/1e3:.1f}KB "
          f"max={biggest/1e3:.0f}KB  ({time.time()-t0:.0f}s)")


if __name__ == "__main__":
    main()
