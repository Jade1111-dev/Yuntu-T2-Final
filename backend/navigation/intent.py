"""Offline T2 commands. Return None for questions or ambiguous instructions.

Route changes are proposals, subject to confirmation in the UI. Stage,
location, gate and permission checks belong to the tools.
"""

import re
import unicodedata

# Long phrases consume shorter alternatives ("coffee shop" is one stop).
_PLACES = {
    "cafe": r"咖啡(?:店|厅|馆)?|拿铁|美式咖啡|\b(?:coffee(?: shop)?|caf[eé]|latte)\b",
    "wc": r"厕所|洗手间|卫生间|\b(?:toilet|restroom|washroom|bathroom|wc)\b",
    "family": r"母婴室|哺乳室|育婴室|\b(?:nursery|baby care room)\b",
    "water": r"饮水|茶水间|接水|打水|喝水|热水|装水|\bwater\b",
    "charge": r"充电|插座|\b(?:charging|charge my phone)\b",
    "lounge": r"休息室|贵宾厅|休息区|\blounge\b",
    "food": r"吃(?:个|点)?(?:饭|东西)|用餐|简餐|[早午晚快]餐|餐厅|餐饮|小吃|\b(?:food|meal|breakfast|lunch|dinner|restaurant)\b",
    "pharmacy": r"药房|药店|买药|\bpharmacy\b",
    "info": r"问询(?:台|处)?|咨询台|\binformation desk\b",
    "access": r"协助服务|特殊旅客服务|\bassistance desk\b",
    "shop": r"便利店|商店|购物|逛街|商场|逛店|\b(?:shop|shopping|store)\b",
}
_SHOPS = {
    "beauty": r"(?:免税)?(?:香化|香水|美妆)|\bperfume\b",
    "boutique": r"(?:免税)?精品",
    "general": r"(?:免税)?烟酒|免税(?:店|区)?|\bduty[ -]?free(?: shop| store)?\b",
    "ferragamo": r"菲拉格慕|ferragamo",
    "chloe": r"chlo[eé]",
    "marc": r"marc ?jacobs",
    "tumi": r"tumi",
    "coach": r"(?<![a-z])coach(?![a-z])",
    "mcm": r"mcm",
}
_TARGET = re.compile(
    "|".join(f"(?P<{key}>{pattern})" for key, pattern in (_PLACES | _SHOPS).items())
)
_DIGITS = {digit: i for i, digit in enumerate("零一二三四五六七八九")} | {"两": 2}
_WORDS = {"one": 1, "two": 2, "five": 5, "ten": 10, "fifteen": 15, "twenty": 20, "thirty": 30}
_TIME = re.compile(
    r"(?P<number>\d+|[零一二两三四五六七八九十]+|half|半|\b(?:"
    + "|".join(_WORDS)
    + r"))[ -]*(?P<unit>分钟?|个?小时|(?:an )?hours?\b|mins?\b|minutes?\b)|一刻钟"
)
_REMOVE = (
    r"不再|不想|不(?:需要|用|要|去|喝|买|吃|上|逛)|取消|跳过|去掉|删除|移除|省掉|略过|"
    r"\b(?:remove|skip|cancel|drop|no|don't want)\b"
)
_VISIT = (
    r"我(?:现在)?(?:想|需要|要|得)|带我|顺路|顺便|(?:^|先|再|想|要)去|安检[之以]?后\s*(?:去|上|吃|喝)|"
    r"安排|加(?:上|入|个|一)|增加|"
    r"(?:喝|买)(?:一?杯)?咖啡|上(?:一?下|个)?(?:厕所|洗手间|卫生间)|"
    r"改(?:为|成|到)|停留|逛(?:一?下)?(?:店|街|免税)|"
    r"\b(?:add|include|insert|take me|stop (?:by|at|for)|want|need|let's|visit|go to|grab|change|update|set)\b"
)
# Explicit completions must match the service on the route. In particular,
# "skip break" must never let the user skip a mandatory checkpoint.
_PROGRESS = {
    "break": r"(?:跳过|结束)(?:这个|这次|当前)?(?:停留|休息)|(?:skip|end) (?:this )?break",
    "security": (
        r"我?(?:已经?)?(?:通过了?|过了?|完成了?)安检了?|我?安检(?:已经?)?(?:完成|过了?|结束)了?|"
        r"(?:i )?(?:passed|cleared|finished) security"
    ),
    "checkin": (
        r"我?(?:已经?)?(?:值完机|办完了?值机|完成了?值机)了?|我?值机(?:已经?)?(?:完成|办完|结束)了?|"
        r"(?:finished )?check[ -]in(?: complete| done)"
    ),
    "bag": (
        r"我?(?:已经?)?(?:办好|办完|完成)了?(?:行李)?托运了?|我?(?:行李)?托运(?:已经?)?(?:完成|办完|好了|结束)了?|"
        r"bag drop (?:complete|done)"
    ),
    "current": (
        r"我?(?:已经?)?(?:当前|这)?(?:一步|步骤|任务)?(?:完成|办完|结束)了?|完成当前步骤|"
        r"(?:done|completed|finished|mark (?:this )?step (?:done|complete))"
    ),
}


def _minutes(match: re.Match) -> int:
    number, unit = match.groups()
    if number is None:
        return 15
    hours = unit.endswith("小时") or "hour" in unit
    if number in ("half", "半"):
        return 30 if hours else -1
    if number.isdigit():
        n = int(number)
    elif number in _WORDS:
        n = _WORDS[number]
    elif number in _DIGITS:
        n = _DIGITS[number]
    elif re.fullmatch("[一二两三四五六七八九]?十[一二三四五六七八九]?", number):
        tens, ones = number.split("十")
        n = _DIGITS.get(tens, 1) * 10 + _DIGITS.get(ones, 0)
    else:
        return -1
    return n * 60 if hours else n


# Immediate needs use the nearest reachable facility. Keep the general stop
# parser independent so planned visits and removals retain their usual meaning.
URGENT_KINDS = {"wc", "pharmacy", "family", "water", "access", "charge", "info"}
_AFTER_SECURITY = re.compile(
    r"安检(?:完|结束)?[以之]?后|(?:过完?|过了|通过)安检\s*(?=再|才)|"
    r"\b(?:(?:after|past) (?:going through |passing |clearing )?(?:the )?security|"
    r"once i (?:pass|clear) security|post[ -]security|airside)\b"
)
_TOILET = re.compile(
    r"内急|尿急|憋不住|上个?[大小]号|公厕|男厕|女厕|廁所|洗手間|衛生間|"
    r"\b(?:toilets|restrooms|washrooms|bathrooms|loo|pee|poop)\b"
)
_MEDICAL = re.compile(
    r"急救|急诊|医务(?:室|站|处|点)|医疗(?:室|站|处|点|中心|救助|帮助|援助)|"
    r"救护(?:车|站)|医护人员|(?:找|需要)(?:个|位)?医生|受伤了?|我伤了|摔伤了?|扭伤了?|晕倒|呼吸困难|"
    r"\b(?:first[ -]aid|clinic|medical (?:emergency|help|care|attention|assistance|station|center|centre)|"
    r"ambulance|injured|(?:need|find) a doctor|(?:i'm|i am|got) hurt|can't breathe)\b"
)
_IMMEDIATE = re.compile(
    r"立刻|立即|现在|马上|赶紧|紧急|急需|急着|很急|最近的?|就近|附近|"
    r"\b(?:now|immediately|right away|urgent(?:ly)?|asap|nearest|closest|nearby|near me)\b"
)
_OTHER_TASK = re.compile(
    r"别(?:去|找|带|加|上)|不打算|无需|算了|不必|没受伤|买药|购药|"
    r"稍后|过一会儿?|待会|等会|等下|明天|以后|之后|然后|顺路|顺便|"
    r"(?:值机|托运|登机|下机|下飞机|过关)(?:完|结束)?后|"
    r"还剩|规定|政策|开放|几点|营业|收费|免费|多少钱|多久|几个|几间|多少个|"
    r"如果|假如|允许|开门|吸烟|抽烟|来得及|赶得上|改签|登机口改|"
    r"换登机口|取行李|取消停留|\b(?:change|switch) (?:my |the )?gate\b|"
    r"\b(?:don't|do not|never|not (?:now|injured|a medical emergency)|no longer|"
    r"later|after|once|then|tomorrow|on the way|wait time|time left|policy|rules|allowed|"
    r"open|hours of operation|fee|free$|cost|how many|how long|if|what time|will i make)\b"
)
_MORE_TIME = re.compile(
    r"不(?:太|大|怎么|一定)?够|太短|(?:拉|上|尿|做|办|用餐)不完|没(?:拉|上)完|多给(?:我)?点时间|"
    r"\b(?:not enough|isn't enough|aren't enough|too short|more time|can't finish|"
    r"cannot finish|isn't long enough|aren't long enough|won't be enough)\b"
)


def urgent(text: str, context: str | None = None) -> tuple[str, int | None] | None:
    """Return a facility and total stay. -1 means more time, with no new total.

    Only pass a topic recovered from a verified proposal as context. Never
    infer a previous need from chat history, a profile or the person's location.
    """
    text = " ".join(unicodedata.normalize("NFKC", text).casefold().replace("’", "'").split())
    text = text.strip(" 。.!~?")
    if not text or len(text) > 600 or _AFTER_SECURITY.search(text):
        return None
    # “Now the bathroom, then check in” describes the next mandatory step,
    # not a reason to delay. Likewise being in a queue is not a wait report.
    text = re.sub(
        r"(?:之后|然后|接着)(?:再)?(?:去|办|过)?(?:值机|安检|托运|登机)$|"
        r"\bthen (?:i will )?(?:check in|board|go through security)$",
        "",
        text,
    )
    duration_text = _TIME.sub("#", text)
    more = _MORE_TIME.search(text)
    if re.search(_REMOVE, text) or _OTHER_TASK.search(text):
        return None
    if re.search(
        r"(?:排队|排了|等了|等待|步行|走路|走|等)\s*(?:还要|要|了|需要)?\s*#|"
        r"#\s*(?:后|的队|排队|queue|wait)|\b(?:wait(?:ing)?(?: for)?|queue(?: for)?) #",
        duration_text,
    ):
        return None
    if not more and re.search(r"\bin #|(?:只剩|只有|还有)\s*#", duration_text):
        return None
    if re.search(r"[-−负]\s*\d|\d\s*(?:[.~至到–]|to|or)\s*\d", text):
        return None
    # “I'm at the coffee shop, find a restroom” is a single request.
    location = re.match(
        r"^(?:我(?:现在)?在|i(?:'m| am) at (?:the )?)([^,;]{1,32})[,;]\s*(.+)", text
    )
    if location and _TARGET.fullmatch(location[1]) and not more:
        text = location[2]
    kinds = {m.lastgroup for m in _TARGET.finditer(text)}
    if _TOILET.search(text):
        kinds.add("wc")
    if _MEDICAL.search(text):
        # A location like “我在厕所摔伤了” is not a second request.
        kinds = {"pharmacy"}
    elif "pharmacy" in kinds:
        return None  # Buying medicine is an ordinary visit.
    if re.search(r"换尿布|喂奶|哺乳|\b(?:nursing room|baby changing room)\b", text):
        kinds.add("family")
    if re.search(
        r"无障碍(?:服务|协助)|特殊协助|协助台|\b(?:special assistance|accessibility desk)\b", text
    ):
        kinds.add("access")
    if re.search(r"饮用水|喝一?[口点]水|补水", text):
        kinds.add("water")
    if len(kinds) > 1 or not kinds.issubset(URGENT_KINDS):
        return None

    # In “5 minutes isn't enough, make it 15 minutes” only the replacement
    # is a requested duration. Never reinterpret the rejected number as a stay.
    tail = text[more.end() :] if more else text
    times = list(_TIME.finditer(tail))
    if len(times) > 1:
        return None
    minutes = _minutes(times[0]) if times else None
    if minutes is not None and not 0 <= minutes <= 120:
        return None
    if more and (
        not times or not re.search(r"改[到为成]|需要|我要|至少|给我|留|make|change|need|give", tail)
    ):
        minutes = -1

    if not kinds:
        if context not in URGENT_KINDS:
            return None
        if more and re.search(
            r"钱|预算|登机|航班|安检|赶路|缓冲|\b(?:flight|board|boarding|buffer|money)\b", text
        ):
            return None
        followup = re.fullmatch(
            r"(?:我)?(?:现在|马上|立刻)(?:就)?(?:想|要|得|需要)(?:去|上|用|去上)了?|"
            r"(?:i )?(?:need|have|want) to (?:go|use it) (?:right )?now|"
            r"(?:请|请帮我|帮我|我想|我要|我需要|给我)?把?(?:这次|当前|本次)?"
            r"(?:停留(?:时间|时长)?|时长)?(?:改成|改为|改到|调整为|留)?\s*#(?:吧|就好)?|"
            r"(?:(?:please )?(?:make it|change (?:it |the stay )?to|set it to|i need|give me) )?#(?: please)?",
            duration_text,
        )
        if not followup and not more:
            return None
        return context, minutes

    kind = kinds.pop()
    if (
        kind == "wc"
        and not more
        and re.search(
            r"(?:去|上)(?:过|完)了?|(?:我|已)在(?:厕所|卫生间|洗手间)|\balready (?:went|used)",
            text,
        )
        and not re.search(r"还想|又|再|仍|现在(?:想|要|就|需要)|again|still", text)
    ):
        return None
    if kind not in ("wc", "pharmacy") and not _IMMEDIATE.search(text):
        return None
    return kind, minutes


def _preferences(text: str) -> dict:
    changes = {}
    if re.search(
        r"不(?:需要|用|要)?托运|没有?(?:行李要?)?托运|取消托运|只有随身|无需?托运|"
        r"\b(?:no checked (?:bags?|baggage|luggage)|carry[ -]on only|remove bag)\b",
        text,
    ):
        changes["bag"] = False
    elif re.search(
        r"有(?:行李要?)?托运|(?:需要|要|加上|办理)托运|托运行李|"
        r"\b(?:add (?:a )?bag|check (?:a|my) bag|have (?:a )?checked (?:bags?|luggage|baggage))\b",
        text,
    ):
        changes["bag"] = True

    if re.search(
        r"没(?:有)?(?:在?线|网)?上?值机|未值机|现场值机|柜台值机|haven't checked in", text
    ):
        changes["online"] = False
    elif re.search(
        r"已(?:经)?(?:在?线|网)上?值机|已(?:经)?值机|值机好了|already checked in|checked in online",
        text,
    ):
        changes["online"] = True

    if re.search(
        r"(?:取消|关闭|不需要)无障碍|(?:用|乘|坐|走|换成)扶梯|(?:take|use) (?:the )?escalator", text
    ):
        changes.update(step_free=False, stairs=False)
    elif re.search(
        r"不(?:想|要)?(?:走|爬)楼梯|避开楼梯|(?:要|用|走|坐|乘|选择|换成|优先)(?:无障碍|电梯|直梯)|"
        r"(?:切换|开启)无障碍|\b(?:avoid (?:the )?stairs|step[ -]free|accessible route|"
        r"(?:take|use) (?:the )?(?:lift|elevator))\b",
        text,
    ):
        changes.update(step_free=True, stairs=False)
    elif re.search(
        r"(?:要|改用|走|爬|换成|优先)(?:步梯|楼梯)|(?:take|use|prefer) (?:the )?stairs", text
    ):
        changes.update(step_free=False, stairs=True)

    if re.search(
        r"自动(?:分配|选择)?(?:值机)?岛|自动选择值机|auto(?:matic)? (?:check.in )?island", text
    ):
        changes["island"] = "auto"
    else:
        island = re.search(
            r"(?:去|选|改到|改成|换到|换成|改为|用)\s*([c-hj-npq])\s*(?:值机)?岛|"
            r"(?:值机岛|island)\s*(?:改成|换成|改到|换到|改为|to)?\s*([c-hj-npq])(?![a-z0-9])",
            text,
        )
        if island:
            changes["island"] = (island[1] or island[2]).upper()
    return changes


def _stops(text: str, changes: dict) -> bool:
    """Treat punctuation and sequencing words as duration/negation boundaries."""
    remove = False
    # A single stop can also carry a trailing qualifier (“吃个饭，安检后”).
    text = _AFTER_SECURITY.sub("安检后", text)
    after_security = "安检后" in text and len(list(_TARGET.finditer(text))) == 1
    # A comma before "stay 10 min" belongs to the preceding visit.
    text = re.sub(r",\s*(?=先?停留|停\d|待|逗留|stay|for|\d+\s*(?:分钟|mins?))", " ", text)
    for phrase in re.split(
        r"[,、;]|然后|再(?=去|买|喝|上|到)|接着|之后|最后|\b(?:and|then|next)\b", text
    ):
        if "安检后" in phrase:
            after_security = True
        targets = [m.lastgroup for m in _TARGET.finditer(phrase)]
        if not targets:
            continue
        if re.search(_REMOVE, phrase):
            remove = True
        elif re.search(_VISIT, phrase):
            remove = False
        times = list(_TIME.finditer(phrase))
        if len(times) > 1:
            return False
        minutes = _minutes(times[0]) if times else None
        if minutes is not None and not 0 <= minutes <= 120:
            return False
        for kind in targets:
            if kind in _SHOPS:
                if remove or (minutes is not None and not 1 <= minutes <= 60):
                    return False
                changes.setdefault("shops", []).append({"id": kind, "minutes": minutes or 10})
            elif remove:
                changes.setdefault("remove_stops", []).append(kind)
            else:
                stop = {"kind": kind}
                if after_security:
                    stop["after_security"] = True
                if minutes is not None:
                    stop["minutes"] = minutes
                changes.setdefault("add_stops", []).append(stop)
    return all(
        len(changes.get(key, [])) <= limit
        for key, limit in (("add_stops", 6), ("remove_stops", 6), ("shops", 5))
    )


def parse(text: str) -> tuple[str, dict] | None:
    """Parse a single utterance without consulting a profile or mutating state."""
    text = " ".join(unicodedata.normalize("NFKC", text).casefold().split()).strip(" 。.!~")
    text = re.sub(r"^(?:please |(?:请(?:你)?|麻烦)?(?:帮我|给我)?\s*)", "", text, count=1)
    if not text or len(text) > 600:
        return None
    if re.search(
        r"[?]|哪|吗|么|能否|是否|还能|来得及|建议|如果|多久|想知道|想问|或者|还是|我找|想找|寻找|"
        r"^(?:找|查询|查一下)|能不能|可不可以|解释|几点|多少钱|还剩|"
        r"(?:不想|不要|别|不用)(?:改|换|加|走直梯|坐电梯)|"
        r"\b(?:don't|do not|never) (?:change|switch|add|take|apply)\b|"
        r"\b(?:how|why|what|when|where|which|if|or|should|can i|could i|find|show me|want to know)\b",
        text,
    ):
        return None

    if re.fullmatch(
        r"(?:确认|确定)?(?:应用|采纳|采用|执行|使用|切换到|就用)(?:这个|新|该|此|推荐的?)?"
        r"(?:方案|路线|计划|修改|变更)?|确认|同意|按这个走|就按这个(?:走|来)|"
        r"(?:apply|confirm|accept|use)(?: (?:the |this )?(?:new )?(?:plan|route|changes|it))?",
        text,
    ):
        return "apply_plan", {}
    if re.fullmatch(
        r"取消|算了|不用了|保(?:留|持)原(?:来|方案|路线)|(?:取消|放弃|撤销|不应用)"
        r"(?:这次|这个|新)?(?:方案|路线|计划|修改|变更|调整)?|"
        r"(?:dismiss|cancel|discard)(?: (?:the )?(?:plan|changes))?|keep original",
        text,
    ):
        return "dismiss_plan", {}
    if re.fullmatch(
        r"(?:对比|比较|看看区别|对比一下|比较一下)(?:新旧|两个)?(?:方案|路线|计划)?|compare(?: (?:the )?(?:plans|routes|options))?",
        text,
    ):
        return "compare_plans", {}
    if re.fullmatch(
        r"(?:预览|看看)(?:新|这个)?(?:方案|路线|计划)|preview(?: (?:the )?(?:plan|route))?", text
    ):
        return "preview_plan", {}
    if re.fullmatch(
        r"(?:我想|我要|我)?先?(?:原地|在这里)?(?:暂停(?:步行|行走)?|停(?:一?下|一会儿?|止步行)|"
        r"别走|等一下|休息一下)|(?:hold|stop|pause)(?: walking| here)?",
        text,
    ):
        return "set_motion", {"action": "hold"}
    if re.fullmatch(
        r"(?:继续|恢复)(?:走|步行|前进|行走|赶路|导航|出发)?|接着走|(?:resume|continue|keep going)(?: walking)?",
        text,
    ):
        return "set_motion", {"action": "resume"}
    for task, pattern in _PROGRESS.items():
        if re.fullmatch(pattern, text):
            return "report_progress", {"task": task}

    # Do not silently round or reinterpret ranges, negative values or decimals.
    if re.search(r"[-−负]\s*\d|\d\s*(?:[.~至到–]|to)\s*\d|排(?:了|过)|等了", text):
        return None
    times = list(_TIME.finditer(text))
    minutes = _minutes(times[0]) if len(times) == 1 else None
    if minutes is not None and not 0 <= minutes <= 120:
        return None
    if (
        minutes is not None
        and re.search(
            r"还(?:得|要|需)?等|排队|等待|还需等待|(?:^|再)等\s*|\b(?:wait|queue|delay)\b", text
        )
        and not _TARGET.search(text)
    ):
        return "report_wait", {"minutes": minutes}

    changes = _preferences(text)
    gate = re.search(
        r"(?:登机口|改到|换到|改成|换成|改为|gate)\s*(?:改为|改成|变成|改到|换到|换成|to|is now|changed to)?了?\s*([ab])\s*(\d{2,3})(?!\d)",
        text,
    )
    if gate and re.search(r"换|变|改|\b(?:change[ds]?|switch|update|new|now|set)\b", text):
        changes["gate"] = gate[1].upper() + gate[2]

    if re.fullmatch(
        r"(?:取消|清空|删除|不逛|不去)(?:所有)?免税(?:店|区)?(?:购物)?了?|(?:remove|skip) duty[ -]?free",
        text,
    ):
        changes["shops"] = []
    elif re.fullmatch(
        r"(?:取消|去掉)(?:上一个)?停留时间|(?:cancel|remove) (?:the )?duration", text
    ):
        changes["add_stops"] = [{"kind": "last", "minutes": 0}]
    elif re.search(
        r"(?:取消|清空|删除|去掉|跳过)(?:所有|全部)?(?:停留点|停留|可选项|可选停留)$|(?:clear|remove|skip) all (?:stops|breaks)",
        text,
    ):
        changes["clear_stops"] = True
    elif re.search(
        r"(?:去掉|取消|删除|移除)(?:最后|上)一(?:个|次|站)(?:停留)?|remove (?:the )?last stop", text
    ):
        changes["remove_stops"] = ["last"]
    elif _TARGET.search(text):
        if not re.search(_VISIT + "|" + _REMOVE, text) or not _stops(text, changes):
            return None
    elif minutes is not None and re.search(r"缓冲|预留|提前|buffer", text):
        changes["buffer_min"] = minutes
    elif minutes is not None and re.search(
        r"停留|改成|改为|改到|(?:change|set) (?:the )?(?:stop|duration|it)", text
    ):
        changes["add_stops"] = [{"kind": "last", "minutes": minutes}]

    if changes.keys() == {"gate"}:
        return "simulate_gate_change", changes
    return ("simulate_plan", {"changes": changes}) if changes else None
