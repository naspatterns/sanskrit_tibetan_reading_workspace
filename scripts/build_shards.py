#!/usr/bin/env python3
"""v2 시제품: 정본 JSONL(우선) + dict.sqlite(아직 정본이 없는 사전) → 표제어별 정적 조각.

원칙: 단어 하나를 찾는 데 요청 하나. 결과를 층으로 나눈다.
  core/     주요 사전 본문 + 대역어(q) + 나머지 층의 건수 요약(m)   ← 검색 즉시
  more/     그 밖의 사전 본문                                         ← 펼칠 때
  grammar/  곡용표·활용·어근 등 문법 자료                             ← 버튼 누를 때
  ac/       자동완성용 표제어 목록 (정규화 표제어 앞 2글자별)
(활용형 역색인 forms/ 는 build_forms.py)

자료 출처
  정본: <HAMSA_DATA>/Sanskrit_Tibetan_Dictionaries/_CONSOLIDATED/**/_canonical/*.jsonl
        저작 하나가 사전 하나. 같은 저작의 여러 파일·판본 중복이 이미 정리돼 있다.
  기존: build/dict.sqlite — 정본으로 대체된 사전(REPLACED)은 빼고 나머지만 쓴다.

조각 번호 = FNV-1a 32bit(headword_norm UTF-8) mod N  (docs/v2/app.js와 동일해야 함)
조각 항목 = [사전id, 표제어 표시형, 본문, 한국어 번역?]

    python3 scripts/build_shards.py
    python3 scripts/build_shards.py --public --out build/shards-public   # 공개 배포용 (PUBLIC_EXCLUDE 제외)
"""
from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import sqlite3
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from transliterate import normalize_headword  # noqa: E402  (docs/translit.js와 같은 정규화)

ROOT = Path(__file__).resolve().parent.parent
DATA_ROOT = Path(os.environ.get("HAMSA_DATA", "/Volumes/Extreme SSD/haMsa"))
CANON = DATA_ROOT / "Sanskrit_Tibetan_Dictionaries" / "_CONSOLIDATED"
DICT_DB = ROOT / "build" / "dict.sqlite"
BILEX_INDEX = ROOT / "docs" / "bilex_index.json"
DICTNAMES = ROOT / "docs" / "dictnames.js"
OUT = ROOT / "build" / "shards-v2"

N_SHARDS = {"core": 4096, "more": 8192, "grammar": 4096}

# ── 정본 작품 ────────────────────────────────────────────────────────
# (id, 파일, 표시 이름, 층, 묶음, 등급)   묶음: en de fr bo sa equiv cjk reverse etc
SKT_PALI_WORKS = [
    ("mw1899", "Sanskrit/Monier-Williams/_canonical/mw1899.jsonl", "Monier-Williams (1899)", "core", "en", 1),
    ("apte1957", "Sanskrit/Apte/_canonical/apte1957.jsonl", "Apte (1957)", "core", "en", 1),
    ("bhsd", "Sanskrit/Edgerton-BHSD/_canonical/bhsd.jsonl", "Edgerton BHSD (1953)", "core", "en", 1),
    ("mw1872", "Sanskrit/Monier-Williams/_canonical/mw1872.jsonl", "Monier-Williams 초판 (1872)", "more", "en", 2),
    ("apte1890", "Sanskrit/Apte/_canonical/apte1890.jsonl", "Apte 초판 (1890)", "more", "en", 2),
    ("mwes1851", "Sanskrit/Monier-Williams/_canonical/mwes1851.jsonl", "Monier-Williams 영→산 (1851)", "more", "reverse", 3),
    ("aptees1884", "Sanskrit/Apte/_canonical/aptees1884.jsonl", "Apte 영→산 (1884)", "more", "reverse", 3),
    ("ped", "Pali/_canonical/ped.jsonl", "PTS Pali-English Dictionary", "core", "en", 1),
    ("buddhadatta", "Pali/_canonical/buddhadatta.jsonl", "Buddhadatta 빨리-영어", "core", "en", 1),
    ("nyanatiloka", "Pali/_canonical/nyanatiloka.jsonl", "Nyanatiloka Buddhist Dictionary", "more", "en", 2),
    ("mizuno", "Pali/_canonical/mizuno.jsonl", "水野弘元 パーリ語辞典", "more", "cjk", 2),
]
PALI_CJK = ["bahan-mahanano", "bahan-mingfa", "mizuno-zh-huang", "mizuno-zh-li", "goenka-glossary",
            "mahinda", "dhammajivi-intro", "zhang-glossary", "wen-glossary"]
# greatdict(Apple 번들판)는 tshig-mdzod-chen-mo(Steinert판)와 같은 저작으로 보여 첫 화면에는 하나만 둔다.
# 두 정본의 병합 여부는 미결 (STATUS.md).
TIB_CORE = ["rangjung-yeshe", "hopkins2015", "t84000", "tshig-mdzod-chen-mo"]
TIB_SKIP = {"mahavyutpatti", "mahavyutpatti-skt"}  # 정본 MVY가 대역어 표로 들어간다
TIB_FILES = {"greatdict": "great-dictionary"}
MVY = "Multilingual/Mahavyutpatti/_canonical/mahavyutpatti.jsonl"
# 공개 배포에서 빼는 정본: registry에 "개인 연구용/개인용"으로 적힌 것 (PCED 추출 빨리 사전, Kokonor 대사전)
PUBLIC_EXCLUDE = {"ped", "nyanatiloka", "mizuno", *PALI_CJK, "greatdict"}

# ── 기존 DB에서 뺄 것: 정본으로 대체됐거나 같은 저작의 다른 파일 ─────
REPLACED = {
    "mwse.dict", "mwse72.dict", "mwes.dict", "mwse.sandic", "mw-sdt.apple",        # → mw1899/1872/es1851
    "aptees.dict", "aptese.dict", "aptese.sandic", "apte-bi.apple",                 # → apte1957/1890/es1884
    "bhsd.apple", "mahavyutpatti", "pali-en.apple",                                 # → bhsd, MVY, buddhadatta
    "bod-rgya.apple", "apple_bod_rgya_tshig_mdzod",                                 # → greatdict
    "macdse.sandic", "skdss.dict", "vcpss.dict",                                    # 같은 저작의 다른 파일
}
LEGACY_CORE = {"macdse.dict"}  # 아직 정본은 없지만 첫 화면에 두는 사전
GRAMMAR_FAMILIES = {"heritage-decl", "dhatupatha"}
GRAMMAR_NAMES = {"jnu-tinanta.apple", "ashtadhyayi-anv.apple", "ashtadhyayi-en.apple",
                 "chandas.apple", "dcs-freq.apple", "siddh-kaumudi.apple"}


def fnv1a(s: str) -> int:
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h ^= b
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def key_of(s: str) -> str:
    return normalize_headword((s or "").strip().strip("-").strip())


def load_dictnames() -> dict[str, dict]:
    meta = {}
    pat = re.compile(r'^\s*"([^"]+)":\s*\{\s*label:\s*("(?:[^"\\]|\\.)*")\s*,(.*)\}', re.M)
    for m in pat.finditer(DICTNAMES.read_text(encoding="utf-8")):
        d = {"label": json.loads(m.group(2))}
        for key in ("tier", "defLang", "subgroup", "family"):
            mm = re.search(key + r':\s*("?)([\w-]+)\1', m.group(3))
            if mm:
                d[key] = int(mm.group(2)) if key == "tier" else mm.group(2)
        meta[m.group(1)] = d
    return meta


def legacy_group(m: dict) -> str:
    if m.get("subgroup") == "reverse":
        return "reverse"
    dl = m.get("defLang", "mixed")
    if dl == "la":
        return "fr"
    return dl if dl in ("en", "de", "fr", "bo", "sa", "equiv") else "etc"


def canonical_works() -> list[dict]:
    works = [dict(id=i, path=CANON / f, label=l, layer=ly, group=g, tier=t, source="canonical")
             for i, f, l, ly, g, t in SKT_PALI_WORKS]
    pali = json.load(open(CANON / "Pali/_canonical/registry.json", encoding="utf-8"))
    for wid in PALI_CJK:
        works.append(dict(id=wid, path=CANON / f"Pali/_canonical/{wid}.jsonl", label=pali[wid]["title"],
                          layer="more", group="cjk", tier=3, source="canonical"))
    tib = json.load(open(CANON / "Tibetan/_canonical/registry.json", encoding="utf-8"))["works"]
    for wid, w in tib.items():
        if wid in TIB_SKIP or w.get("tier") == "scan-ref":
            continue
        path = CANON / f"Tibetan/_canonical/{TIB_FILES.get(wid, wid)}.jsonl"
        group = {"bo-en": "en", "bo-bo": "bo", "bo-sa": "equiv"}.get(w["lang"], "en")
        core = wid in TIB_CORE
        works.append(dict(id=wid, path=path, label=re.sub(r"\s*[—(].*$", "", w["title"]) or w["title"],
                          layer="core" if core else "more", group=group,
                          tier=1 if core else (2 if w.get("tier") == "major" else 3), source="canonical"))
    return works


def display_hw(hw: dict) -> tuple[str, str]:
    """(검색 키의 바탕이 되는 문자열, 화면에 보일 표제어)"""
    if "iast" in hw:
        return hw["iast"], hw["iast"]
    if "wylie" in hw:
        return hw["wylie"], hw["wylie"] + (" " + hw["bo"] if hw.get("bo") else "")
    return hw.get("en", ""), hw.get("en", "")


def write_shards(layer: str, buckets: dict[int, dict]) -> dict:
    out = OUT / layer
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    total = biggest = 0
    for sid, obj in buckets.items():
        raw = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        data = gzip.compress(raw, compresslevel=9, mtime=0)
        (out / f"{sid:04x}.json.gz").write_bytes(data)
        total += len(data)
        biggest = max(biggest, len(data))
    return {"files": len(buckets), "bytes": total, "avg_bytes": total // max(len(buckets), 1),
            "max_bytes": biggest}


def main() -> None:
    global OUT
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--public", action="store_true", help="공개 배포용: PUBLIC_EXCLUDE의 사전을 뺀다")
    ap.add_argument("--out", help="출력 폴더 (기본 build/shards-v2)")
    args = ap.parse_args()
    if args.out:
        OUT = (ROOT / args.out).resolve() if not os.path.isabs(args.out) else Path(args.out)
    t0 = time.time()
    if not CANON.is_dir():
        sys.exit(f"정본 데이터 폴더가 없습니다: {CANON} (SSD 연결 또는 HAMSA_DATA 확인)")
    OUT.mkdir(parents=True, exist_ok=True)
    dicts: dict[str, dict] = {}                       # id -> 메타
    layers = {ly: defaultdict(dict) for ly in N_SHARDS}  # layer -> shard -> key -> [items]
    summary = defaultdict(lambda: defaultdict(int))   # key -> dict id -> 건수 (more/grammar)
    all_keys: set[str] = set()
    tib_keys: set[str] = set()                        # 티벳어 표제어 (문장 분석기의 최장일치 분절용)
    report = {"canonical": {}, "legacy": {}, "skipped": {}}

    def add(layer: str, key: str, item: list) -> None:
        layers[layer][fnv1a(key) % N_SHARDS[layer]].setdefault(key, []).append(item)
        all_keys.add(key)
        if layer != "core":
            summary[key][item[0]] += 1

    # ── 1. 정본 ──────────────────────────────────────────────────────
    for w in canonical_works():
        if args.public and w["id"] in PUBLIC_EXCLUDE:
            report["skipped"][w["id"]] = "공개 배포 제외 (개인 연구용 자료)"
            continue
        if not w["path"].exists():
            report["skipped"][w["id"]] = "파일 없음"
            continue
        merged: dict[tuple, list] = {}   # (key, 표시 표제어) -> 본문 줄들
        records = 0
        with open(w["path"], encoding="utf-8") as f:
            for line in f:
                d = json.loads(line)
                body = (d.get("body") or "").strip()
                if not body or d.get("level") == "EXTRA":
                    continue
                if w["id"] == "buddhadatta" and d.get("direction") == "en-pi":
                    continue  # 영→빨 방향은 첫 화면에서 뺀다
                base, shown = display_hw(d.get("hw") or {})
                key = key_of(base)
                if not key:
                    continue
                merged.setdefault((key, shown), []).append(body)
                if "wylie" in (d.get("hw") or {}):
                    tib_keys.add(key)
                records += 1
        if not merged:
            report["skipped"][w["id"]] = "엔트리 단위 본문 없음 (페이지 정렬 정본 등)"
            continue
        for (key, shown), bodies in merged.items():
            add(w["layer"], key, [w["id"], shown, "\n".join(bodies)])
        dicts[w["id"]] = {k: w[k] for k in ("label", "layer", "group", "tier", "source")}
        report["canonical"][w["id"]] = {"records": records, "cards": len(merged)}
        print(f"  정본 {w['id']:<28} {records:>8,} 레코드 → {len(merged):>8,} 카드 [{w['layer']}]", flush=True)

    # ── 2. 기존 DB (정본이 아직 없는 사전) ───────────────────────────
    names = load_dictnames()
    db = sqlite3.connect(f"file:{DICT_DB}?mode=ro", uri=True)
    legacy = {}
    for did, name, family in db.execute("SELECT id, name, family FROM dictionaries"):
        if name in REPLACED or name.startswith("tib_"):
            report["skipped"][name] = "정본으로 대체"
            continue
        m = names.get(name, {})
        fam = family or m.get("family")
        if fam in GRAMMAR_FAMILIES or name in GRAMMAR_NAMES:
            layer = "grammar"
        elif name in LEGACY_CORE:
            layer = "core"
        else:
            layer = "more"
        legacy[did] = dict(id=str(did), name=name, label=m.get("label", name), layer=layer,
                           group=legacy_group(m), tier=1 if name in LEGACY_CORE else m.get("tier", 3),
                           family=fam, source="legacy")
    seen = set()
    counts = defaultdict(int)
    q = ("SELECT dict_id, headword, headword_norm, body, body_ko FROM entries "
         f"WHERE dict_id IN ({','.join(map(str, legacy))}) ORDER BY id")
    for did, hw, norm, body, body_ko in db.execute(q):
        if not norm:
            continue
        d = legacy[did]
        if d["family"] == "heritage-decl":
            # 곡용표 본문은 build_forms.py가 원본 번들에서 구조화해 decl/ 층으로 만든다. 여기서는 있다는 표시만.
            summary[norm]["decl"] = 1
            all_keys.add(norm)
            continue
        body = (body or "").strip()
        dup = (norm, d["family"] or did, body)
        if dup in seen:
            continue
        seen.add(dup)
        add(d["layer"], norm, [d["id"], hw, body] + ([body_ko] if body_ko else []))
        counts[did] += 1
    seen.clear()
    dicts["decl"] = {"label": "곡용표 (Sanskrit Heritage)", "layer": "grammar", "group": "etc", "tier": 3,
                     "family": "heritage-decl", "source": "legacy"}
    for did, d in legacy.items():
        if counts[did]:
            dicts[d["id"]] = {k: d[k] for k in ("name", "label", "layer", "group", "tier", "family", "source")}
            report["legacy"][d["name"]] = counts[did]

    # ── 3. 대역어: 정본 MVY + 기존 색인의 나머지 소스 ─────────────────
    bx = json.load(open(BILEX_INDEX, encoding="utf-8"))
    sources = bx["s"]
    mvy_idx = sources.index("mahavyutpatti")
    eq = defaultdict(list)   # key -> [entry]
    for table in ("k", "t", "z"):
        for norm, idxs in bx[table].items():
            for i in dict.fromkeys(idxs):
                if bx["e"][i][2] != mvy_idx:      # 기존 MVY 행은 정본으로 교체
                    eq[norm].append(bx["e"][i])
    n_mvy = 0
    with open(CANON / MVY, encoding="utf-8") as f:
        for line in f:
            d = json.loads(line)
            hw = d.get("hw") or {}
            sa, bo, zh = hw.get("sa_iast") or "", hw.get("bo_wylie") or "", d.get("zh") or []
            if not (sa or bo):
                continue
            ent = [sa, bo, mvy_idx, d.get("category") or "", "/".join(zh), d.get("mvy_num")]
            for k in {key_of(sa), key_of(bo), *(key_of(z) for z in zh)} - {""}:
                eq[k].append(ent)
            n_mvy += 1
    report["equiv"] = {"mvy_canonical": n_mvy, "keys": len(eq)}
    core = layers["core"]
    n = N_SHARDS["core"]
    wrapped = defaultdict(dict)
    for sid, obj in core.items():
        for key, items in obj.items():
            wrapped[sid][key] = {"h": items}
    for key, ents in eq.items():
        wrapped[fnv1a(key) % n].setdefault(key, {})["q"] = ents
        all_keys.add(key)
    for key, cnt in summary.items():
        wrapped[fnv1a(key) % n].setdefault(key, {})["m"] = cnt
    layers["core"] = wrapped

    # ── 4. 쓰기 ──────────────────────────────────────────────────────
    stats = {"n_shards": N_SHARDS, "equiv_sources": sources, "layers": {}}
    for layer, buckets in layers.items():
        stats["layers"][layer] = s = write_shards(layer, buckets)
        print(f"[{layer}] files={s['files']:,} total={s['bytes']/1e6:.1f}MB "
              f"avg={s['avg_bytes']/1e3:.1f}KB max={s['max_bytes']/1e3:.0f}KB  ({time.time()-t0:.0f}s)", flush=True)

    out = OUT / "ac"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir()
    groups = defaultdict(list)
    for k in sorted(all_keys):
        # 한자 등은 한 글자가 한 단어라 첫 글자만으로 묶는다 (docs/v2/app.js acPath와 동일)
        groups[k[:1] if ord(k[0]) >= 0x2E80 else k[:2]].append(k)
    total = biggest = 0
    for prefix, words in groups.items():
        fn = "".join(f"{ord(c):04x}" for c in prefix) + ".json.gz"
        data = gzip.compress(json.dumps(words, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
                             compresslevel=9, mtime=0)
        (out / fn).write_bytes(data)
        total += len(data)
        biggest = max(biggest, len(data))
    stats["layers"]["ac"] = {"files": len(groups), "bytes": total, "max_bytes": biggest, "keys": len(all_keys)}
    print(f"[ac] keys={len(all_keys):,} files={len(groups):,} total={total/1e6:.1f}MB max={biggest/1e3:.0f}KB")

    # 티벳어 표제어 목록: 첫 음절별로 묶는다 → 분석기가 구절의 음절마다 한 조각씩만 받는다
    out = OUT / "tibhw"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir()
    TIBHW = 1024
    tb = defaultdict(lambda: defaultdict(list))
    for k in sorted(tib_keys):
        first = k.split(" ", 1)[0]
        tb[fnv1a(first) % TIBHW][first].append(k)
    total = 0
    for sid, obj in tb.items():
        data = gzip.compress(json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
                             compresslevel=9, mtime=0)
        (out / f"{sid:04x}.json.gz").write_bytes(data)
        total += len(data)
    stats["tibhw_shards"] = TIBHW
    stats["layers"]["tibhw"] = {"files": len(tb), "bytes": total, "keys": len(tib_keys)}
    print(f"[tibhw] keys={len(tib_keys):,} files={len(tb):,} total={total/1e6:.1f}MB")

    (OUT / "meta.json").write_text(
        json.dumps({"dicts": dicts, "stats": stats}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    (OUT / "build_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"사전 {len(dicts)}종 (정본 {len(report['canonical'])}, 기존 {len(report['legacy'])}), "
          f"제외 {len(report['skipped'])} — {time.time()-t0:.0f}s → {OUT}")


if __name__ == "__main__":
    main()
