"""Local lexical retrieval for the Baiyun T2 demo. Never index passenger content."""

import json
import re
from functools import lru_cache
from pathlib import Path
from unicodedata import normalize

ROOT = "https://github.com/cytochronne/RBCC/blob/feature/baiyun-web/doc/"
DOCS = {"sources": ROOT + "baiyun-t2-sources.md", "guide": ROOT + "baiyun-t2.md"}
LIMITS = re.compile(
    r"收费|免费|价格|费用|多少钱|提前几|限重|公斤|重量|超重|尺寸|几件|签证|有效期|免签|电话|液体|充电宝|锂电|"
    r"违禁|打火机|刀具|宠物|关柜时间|托运截止|实时排队|值机截止|停止值机|开放时间|"
    r"\bfees?\b|how much (?:does|is|to|for)|\bcosts?\b|allowance|visa|weight|price|power bank|"
    r"batter(?:y|ies)|liquid|\bkg\b|check[ -]?in (?:deadline|cutoff)|opening hours",
    re.IGNORECASE,
)
GATE = re.compile(r"(?<![a-z0-9])([ab])\s*(\d{2,3})(?![a-z0-9])")
LOCATION = re.compile(r"楼|层|指廊|在哪|哪里|位置|坐标|[1-4]\s*f|floor|level|where|location|pier")
CHECKIN = re.compile(r"值机|办票|托运|柜台|check[ -]?in|bag drop|counter")
COUNTER = re.compile(r"(?<![a-z0-9])([c-hj-npq])\s*(\d{2})(?![a-z0-9])")
ISLAND = re.compile(
    r"(?<![a-z0-9])([c-hj-npq])\s*(?:值机)?岛|(?:island|值机岛)\s*([c-hj-npq])(?![a-z0-9])"
)


def _grams(text):
    return {
        w[i : i + 2]
        for w in re.findall(r"[\u4e00-\u9fff]+|[a-z0-9-]+", text.lower())
        for i in range(len(w) - 1)
    }


@lru_cache(maxsize=1)
def _index():
    docs = json.loads(Path(__file__).with_name("t2-guide.json").read_text(encoding="utf8"))
    return [
        (title, aliases.lower().split("|"), body, source, scope, _grams(title), _grams(body))
        for title, aliases, body, source, *scope in docs
    ]


def _codes(label):
    """Shared Web locations may be labelled B255,B256 or B269,270."""
    for part in label.split(","):
        yield part if part[0].isalpha() else label[0] + part


@lru_cache(maxsize=1)
def _gates():
    # The graph sets the answer. The separate index only describes provenance.
    from .t2 import graph

    ref = json.loads(Path(__file__).with_name("t2-reference-gates.json").read_text(encoding="utf8"))
    web = {
        code: point["floor"]
        for point in graph()["walk_points"]
        if point["kind"] == "gate"
        for code in _codes(point["id"].removeprefix("gate"))
    }
    return web, {code: floor for floor, group in ref.items() for code in group}


def _source(title, excerpt):
    return {"title": title, "url": DOCS["sources"], "excerpt": excerpt}


def _gate_hit(text, gate):
    if not (LOCATION.search(text) or GATE.fullmatch(text.strip(" ?。"))):
        return None
    refs = [area.upper() + number for area, number in GATE.findall(text)]
    if not refs and gate and re.search(r"我的登机口|我该去|登机口在[哪几]|my gate", text):
        refs = list(_codes(gate))
    if not refs:
        return None
    current, study = _gates()
    notes = ["值机和托运在 3F 出发大厅。"] if CHECKIN.search(text) else []
    for key in dict.fromkeys(refs[:4]):
        if key not in current:
            notes.append(f"Web 演示未收录 {key}，无法确认楼层。")
            continue
        floor = current[key]
        evidence = "与 T2 Walk 一致" if study.get(key) == floor else "仅按 Web 演示设置"
        notes.append(f"{key} 登机口在 {floor}（{evidence}）。")
    return _source(
        "登机口楼层 · Web 路网", "".join(notes) + "楼层未经现场实测，请核对航显和指示牌。"
    )


def _counter_hit(text):
    """Look up named counters without deriving a real passenger's check-in assignment."""
    counter = COUNTER.search(text)
    island = ISLAND.search(text)
    list_islands = re.search(
        r"哪些值机岛|值机岛有哪|几个值机岛|值机岛数量|check[ -]?in islands", text
    )
    if not (counter or island or list_islands):
        return None
    from .t2 import graph

    points = [p for p in graph()["walk_points"] if p["kind"] in ("checkin", "bag")]
    if list_islands:
        islands = sorted({p["group"] for p in points if p.get("group")})
        detail = f"3F 演示区有 {len(islands)} 个值机岛，分别为{'、'.join(islands)}。"
    else:
        key = (counter[1] + counter[2] if counter else island[1] or island[2]).upper()
        label = f"{key} 柜台" if counter else f"{key} 岛"
        point = next((p for p in points if key in (p["id"], p.get("group"))), None)
        detail = (
            f"演示中的 {label}位于 {point['floor']} 出发大厅。"
            if point
            else f"Web 演示未收录 {label}。"
        )
    return _source("值机岛与柜台 · Web 路网", detail + "实际办理柜台请查航显或向航司确认。")


def search(text: str, gate: str = "") -> list[dict]:
    """Match exact map queries before ranking the applicable guide sections."""
    text = normalize("NFKC", text).lower().replace("哪一层", "哪层")
    if LIMITS.search(text):
        return []
    compare = re.search(
        r"[ab]\s*区|[ab]\s*(?:和|、|与|/)\s*[ab](?![a-z0-9])|(?:两层|[1-4]f).*(?:相似|相同|一样|外观|区别)",
        text,
    )
    if compare:
        text += " 楼层"
    if re.search(r"(?<![a-z0-9])b1(?!\d)", text):
        text += " 交通中心"
    elif re.search(r"(?<![a-z0-9])b2(?!\d)", text):
        text += " 停车"
    scope = gate[:1]
    if re.search("国际|边检|出境|international|immigration|passport", text):
        scope = "A"
    elif re.search("国内|domestic", text):
        scope = "B"
    words = _grams(text)
    exact = _counter_hit(text) or _gate_hit(text, gate)
    ranked = [(1000, exact)] if exact else []
    # Prefer the hall when asked where to check in, the concourse overview
    # when comparing levels, and the 3F layout when both activities coincide.
    preferred = None
    if "值机" in text and "登机" in text and "3f" in text:
        preferred = "3F "
    elif CHECKIN.search(text) and LOCATION.search(text):
        preferred = "值机与"
    elif compare or re.search(r"(?:国内|国际)出发.*[哪几][楼层]", text):
        preferred = "T2 候机区"
    for title, aliases, body, source, areas, heading, terms in _index():
        if areas and scope and scope not in areas:
            continue
        hits = sum(1 for s in aliases if s in text)
        if not hits and len(words & heading) < 2:
            continue
        score = 12 * hits + 4 * len(words & heading) + len(words & terms)
        if preferred and title.startswith(preferred):
            score += 100
        ranked.append((score, {"title": title, "excerpt": body, "url": DOCS[source]}))
    return [hit for _, hit in sorted(ranked, key=lambda x: -x[0])[:3]]


def local_info(text, hits):
    if LIMITS.search(text):
        return "现有白云 T2 演示资料没有这项实时或航司政策依据，请向航司或机场现场服务台核实。"
    if hits and hits[0]["title"].startswith("登机口楼层"):
        return hits[0]["excerpt"]
    if hits and not re.search(
        r"咖啡|coffee|用餐|吃饭|来得及|赶得上|余量|多久|还[能剩]|晚到|改签|打车还是|路线|下一步|路上",
        text,
    ):
        return hits[0]["excerpt"]
    return None
