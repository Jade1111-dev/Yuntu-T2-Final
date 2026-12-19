"""Local T2 answers and a narrow, non-positional context for optional chat providers."""

import math
import re
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Literal

from pydantic import Field

from .itinerary import boarding_status
from .models import Data

if TYPE_CHECKING:
    from .t2 import Question, Result, Stage

CHINA = timezone(timedelta(hours=8))


class Live(Data):
    # Epoch milliseconds from the demo clock, not device location or server time.
    clock: float = Field(ge=0, le=253402214400000)
    eta: float = Field(ge=0, le=253402214400000)
    stage: str = Field(max_length=120)


class Road(Data):
    mode: Literal["taxi", "driving", "transit", "walking"]
    duration_s: int = Field(ge=0, le=86400)


class Turn(Data):
    question: str = Field(min_length=1, max_length=600)
    answer: str = Field(min_length=1, max_length=1200)


# Every returned search term is supported by the facility directory.
FACILITIES = {
    "卫生间": r"厕所|洗手间|卫生间|toilet|restroom|\bwc\b",
    "母婴室": r"母婴|哺乳|奶粉|nursery",
    "咖啡": r"咖啡|coffee|café",
    "饮水": r"饮水|接水|打水|热水|water",
    "充电": r"充电|插座|charging",
    "餐饮": r"餐饮|吃饭|餐厅|用餐|饿了|restaurant",
    "电梯": r"电梯|直梯|升降机|elevator|lift",
    "休息": r"休息|贵宾厅|lounge",
    "停车": r"停车场|车库|parking",
    "药房": r"药房|药店|pharmacy",
}


def facility(text: str) -> str | None:
    code = re.search(r"\b([A-B]\d{2,3}|[C-HJ-NPQ]\d{2})\b", text.upper(), re.ASCII)
    if code:
        return code.group()
    return next(
        (name for name, pattern in FACILITIES.items() if re.search(pattern, text, re.IGNORECASE)),
        None,
    )


def arrival(query: "Question", result: "Result") -> datetime:
    if query.live:
        return datetime.fromtimestamp(query.live.eta / 1000, CHINA)
    return result.schedule.arrival_at.astimezone(CHINA)


def arrival_answer(query: "Question", result: "Result | None") -> str | None:
    """M2 airport-entry question. Keep road ETA and café departure queries separate."""
    text = re.sub(r"\s+", "", query.question.lower())
    if not (
        re.search(r"(?:到达?|抵达|赶到|进入?)(?:广州)?(?:白云)?(?:机场|航站楼|t2)|入楼|进楼", text)
        and re.search(r"最晚|最迟|几点|何时|什么时候|多早", text)
    ):
        return None
    if re.search(r"离开|离店|几点走|出发|机场后|进楼后|航站楼后|入楼后", text):
        return None
    if not re.search(r"最晚|最迟", text) and re.search(r"预计|打车|地铁|公交|路上", text):
        return None
    trip = query.trip
    if not trip or not result:
        return "先选 T2 入口，填好登机口、登机截止和预计进楼时间。规划后，我可以倒推最晚入楼时间。"
    if query.progress or query.live:
        eta = arrival(query, result)
        return (f"行程已启动，按当前进度预计 {eta:%m月%d日 %H:%M} 到 {trip.gate}。"
                "最晚入楼时间仅在出发前试算。")
    e = result.schedule.evidence
    cutoff = trip.cutoff_at.astimezone(CHINA)

    def clock(time):
        local = time.astimezone(CHINA)
        return local.strftime("%H:%M" if local.date() == cutoff.date() else "%m月%d日 %H:%M")

    answer = f"按当前模拟路线从 {trip.origin} 入楼，登机截止 {cutoff:%H:%M}，预留 {trip.buffer_min} 分钟。"
    if e.latest_full_at:
        visits = "保留全部停留，" if trip.shops or trip.stops else ""
        answer += f"{visits}最晚 {clock(e.latest_full_at)} 进入 T2。"
    elif trip.shops or trip.stops:
        answer += "保留全部停留的入楼时间未能核实。"
    if e.latest_flex_at and e.latest_flex_at != e.latest_full_at:
        required = "保留紧急停留，" if any(s.urgent for s in trip.stops) else ""
        answer += f"取消可选停留，{required}最晚 {clock(e.latest_flex_at)} 入楼。"
    elif not e.latest_full_at:
        answer += "请核对行程和营业时间。"
    return answer + "值机和托运截止请另向航司确认，建议为排队波动多留时间。"


def is_current(live: Live, stage: "Stage") -> bool:
    # Only match a known stage. Never copy a client-supplied label into the prompt.
    label = re.sub(r" · (?:办理中|停留中|等候中|换层中|步行中|途中停留)$", "", live.stage)
    return label in {stage.name, f"{stage.floor} · {stage.name}", f"{stage.floor} · 前往 {stage.name}"}


def _route_cursor(stages: list["Stage"], spent: int) -> tuple[int, int]:
    """First unfinished step and seconds into it. Paused time never advances a step."""
    for index, step in enumerate(stages):
        if spent < step.walk_s + step.service_s:
            return index, spent
        spent -= step.walk_s + step.service_s
    return len(stages), 0


def underground_answer(query: "Question", result: "Result | None") -> str | None:
    """Explain the planned entrance through the first departure-hall task."""
    text = re.sub(r"\s+", "", query.question.upper())
    floors = set(re.findall(r"(?<![A-Z0-9])B[12](?!\d)", text))
    if re.search(r"地铁出站|机场北站出站|出地铁", text):
        floors.add("B1")
    if re.search(r"停车后|停好车|停完车", text):
        floors.add("B2")
    transfer = re.search(r"哪[部台个座条]?(?:电梯|直梯|扶梯|楼梯)|怎么换层", text)
    screen = re.search(r"初检.*(?:怎么办|怎么走|怎么过|怎么做|在哪|去哪|做什么)", text)
    directions = floors and re.search(r"怎么走|怎么上楼|怎么进楼|下一步|先去哪", text)
    if len(floors) > 1 or (not floors and re.search(r"[1-4]F|安检后|候机", text)):
        return None
    if not (transfer or screen or directions):
        return None
    if facility(query.question) not in {None, "电梯"} or re.search(
        r"[AB]\d{2,3}|登机口|机位|改签|来得及|赶得上|多久|几点|最近|实时", text
    ):
        return None

    origin = query.trip.origin if query.trip else None
    # A position without a trip may just be the preview marker.
    floor = next(iter(floors), origin or (query.position.floor if query.position else None))
    check = "按初检员提示放置随身行李，检查后核对并取回物品。" if screen else ""
    note = "入楼初检不能代替出发安检，请以现场指引为准。"
    if floor is None:
        return (f"从 B1 地铁或 B2 停车区出发，先通过连廊初检，再上到 3F 出发大厅。{check}"
                f"选择入口和登机口并规划后可查看具体换层路线。{note}")
    if floor not in {"B1", "B2"}:
        return None
    if not result or floor != origin:
        entry = "地铁出站后前往地铁连廊" if floor == "B1" else "停车后按所在区域前往东区或西区连廊"
        hint = f"当前行程入口仍为 {origin}。" if origin else "规划后可查看具体换层路线。"
        return f"{floor} 入口示意。{entry}，按 T2 出发标识通过入楼初检，再上到 3F 出发大厅。{check}{hint}{note}"

    stages = result.stages
    index, elapsed = _route_cursor(stages, query.progress.spent_s if query.progress else 0)
    hall = next((i for i, s in enumerate(stages) if s.floor == "3F"), len(stages))
    if index >= hall:
        if transfer and not floors:
            return None  # A later elevator question may concern the airside transfer.
        return f"模拟行程已完成从 {floor} 到出发大厅的换层，无需返回。入楼初检和出发安检是两道检查。"

    steps = stages[index:hall + 1]
    answer = f"{floor} 入口模拟路线。"
    if any(s.kind == "screen" for s in stages[:index]):
        answer += "入楼初检已完成。"
        check = ""
    current = steps[0]
    if query.progress and elapsed >= current.walk_s:
        if current.kind == "screen":
            answer = f"{floor} 模拟行程正在进行入楼初检。{check}"
            check = ""
            steps = steps[1:]
        elif current.next_floor:
            answer += f"正在换层，{current.name}。"
            steps = steps[1:]
    route = "，再到 ".join(f"{s.floor} {s.name}" for s in steps if s.kind not in {"walk", "relocate"})
    answer += ("前往 " + route + "。" if route else "") + check
    if transfer and any(s.kind in {"stairs", "escalator"} for s in steps):
        answer += "如需直梯，可发送「改走直梯」试算。"
    return answer + note


def summary(query: "Question", result: "Result | None") -> dict:
    """Never forward client-supplied stage text, private profile fields or road addresses."""
    trip = query.trip
    if not result or not trip:
        return {"planned": False}
    eta = arrival(query, result)
    margin = math.floor((trip.cutoff_at - eta).total_seconds())
    steps = []
    current = None
    left = query.progress.spent_s if query.progress else None
    for stage in result.stages:
        name = stage.name.removesuffix(" · 无障碍通道").replace("低位值机", "值机")
        steps.append([stage.floor, name, stage.walk_s, stage.service_s])
        if left is not None:
            if 0 <= left < stage.walk_s + stage.service_s:
                current = f"前往 {name} 途中" if left < stage.walk_s else name
            left -= stage.walk_s + stage.service_s
        elif query.live and is_current(query.live, stage):
            current = f"前往 {name} 途中" if " · 前往 " in query.live.stage else name
    info = {
        "gate": trip.gate,
        "gate_floor": result.stages[-1].floor,
        "terminal_entry": trip.start_at.astimezone(CHINA).isoformat(),
        "gate_arrival": eta.isoformat(),
        "cutoff": trip.cutoff_at.astimezone(CHINA).isoformat(),
        "buffer_min": trip.buffer_min,
        "margin_s_before_cutoff": margin,
        "status": boarding_status(margin, trip.buffer_min),
        "steps": steps,
    }
    if query.live:
        info["demo_clock"] = datetime.fromtimestamp(query.live.clock / 1000, CHINA).isoformat()
        if query.progress:
            if left == 0:
                current = "已到达登机口"
        elif query.live.stage == "已到达登机口":
            current = "已到达登机口"
        elif query.live.stage.endswith("前往白云机场 T2"):
            current = "前往机场"
        elif query.live.stage.startswith("已抵达机场"):
            current = "正在进楼"
        info["current_stage"] = current
    if query.road:
        info["road_minutes"] = math.ceil(query.road.duration_s / 60)
        info["road_mode"] = query.road.mode
    return info


def local_answer(query: "Question", result: "Result | None", target: str | None) -> str:
    text = query.question.lower()
    trip = query.trip
    if re.search(r"堵|交通|打车|地铁|到机场|出发时间|路上要多久|几点走|taxi|traffic|metro", text):
        if query.road:
            mode = {"taxi": "打车", "driving": "自驾", "transit": "公交或地铁", "walking": "步行"}[
                query.road.mode
            ]
            return (
                f"所选{mode}路线预计约 {math.ceil(query.road.duration_s / 60)} 分钟。"
                "这不是实时路况。可在「到机场」重新查询，再比较进航站楼的时间。"
            )
        return (
            "打车从 3F 出发层下车，地铁从 B1 机场北站进楼，还要预留上楼时间。"
            "在「到机场」比较两种路线。这里没有实时路况。"
        )
    if target and target not in ("咖啡", "餐饮"):
        return f"点下方按钮查找「{target}」，选中结果就能在地图上查看。记得核对楼层和安检分区。"
    if not trip or not result:
        if target:
            return "先查查附近的店吧。填好登机口、登机截止时间和预计进楼时间后，我就能算出可以停留多久。"
        return (
            "先在「行程」填登机口和登机截止时间，再选如何到机场。"
            "到达时间还没定也没关系，可以先手动填一个时间试算。"
        )
    eta = arrival(query, result)
    margin = math.floor((trip.cutoff_at - eta).total_seconds())
    spare = (margin - max(1, trip.buffer_min * 60)) // 60
    deadline = trip.cutoff_at.astimezone(CHINA)
    day = "" if eta.date() == deadline.date() else "%m 月 %d 日 "
    when = eta.strftime(day + "%H:%M")
    timing = f"预计 {when} 到 {trip.gate}，登机截止 {deadline:%H:%M}。"
    # Ignore the walked prefix, including any earlier visit to the same
    # desk. An immediate care stop must not be dropped to save time.
    steps = result.stages
    if query.progress:
        index, _ = _route_cursor(steps, query.progress.spent_s)
        steps = steps[index:]
    elif query.live:
        index = next((i for i, s in enumerate(steps) if is_current(query.live, s)), 0)
        steps = steps[index:]
    pending = {s.kind for s in trip.stops if s.urgent}
    needs_help = any(s.stop_id and s.kind in pending for s in steps)
    if needs_help:
        risk = "预计赶不上截止" if margin <= 0 else "时间紧"
        urgent = risk + "，请先处理紧急需求，并请工作人员协助联系航司。"
    else:
        urgent = (
            "预计无法在截止前到达，请立即联系航司确认登机或改签。"
            if margin <= 0
            else "时间紧，建议跳过可选停留，直接前往登机口。"
        )
    if query.live and query.live.stage == "已到达登机口":
        return f"你已到达 {trip.gate}。登机截止 {deadline:%H:%M}。" + (
            urgent if margin <= 0 else "请留意登机广播，准备好证件和登机牌。"
        )
    if target:
        stop = 10 if target == "咖啡" else 30
        if spare < stop:
            return timing + (urgent if spare <= 0 or needs_help else f"预留后只剩 {spare} 分钟，建议先去登机口。")
        return (
            timing + f"扣除 {trip.buffer_min} 分钟预留，还剩 {spare} 分钟。"
            f"若停留 {stop} 分钟，绕行和排队合计别超过 {spare - stop} 分钟。"
        )
    if "免税" in text:
        if trip.gate.startswith("B"):
            return "这次是国内出发，路线不经过国际免税区。"
        shops = "、".join(s.name for s in steps if s.kind == "shop" and not s.stop_id)
        return "国际查验后前往 3F 免税区。" + (
            f"行程已安排 {shops}。" if shops else "可在「免税店」选择商店和停留时间试算。"
        )
    if re.search(r"值机|托运|安检|下一步|怎么走|路线|check.?in|security|next", text):
        route = " → ".join(f"{s.floor} {s.name}" for s in steps if s.kind not in ("walk", "relocate"))
        return f"按当前路线走：{route}。请以现场指引为准。"
    if spare <= 0:
        return timing + urgent
    return (
        timing
        + f"扣除 {trip.buffer_min} 分钟预留，还有 {spare} 分钟。排队时间为估算，请留意现场通知。"
    )
