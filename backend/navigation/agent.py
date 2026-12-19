"""Bounded OpenAI-compatible T2 tool calls, adapted from main's runtime and protocol."""

import json
import re
from pathlib import Path
from time import monotonic
from typing import TYPE_CHECKING
from unicodedata import normalize

import httpx

from .. import deepseek, usage
from . import advisor, agent_tools, equipment_advice

if TYPE_CHECKING:
    from .t2 import Question, Result

PROMPT = (Path(__file__).parent / "prompts" / "t2.md").read_text(encoding="utf-8")
MAX_ROUNDS, MAX_CALLS, TIME_BUDGET = 6, 16, 25
REPAIR = (
    "\n上轮回复格式错误，已整轮丢弃，未运行该轮工具。保留之前的有效结果。"
    "如需查询，请用原生 tool_calls。最终回答只写给旅客看的文字。"
)


def _markup(text):
    # DeepSeek sometimes emits full-width bars or line breaks inside protocol tags.
    compact = "".join(normalize("NFKC", text).casefold().split()).replace("|", "")
    return any(
        tag in compact
        for tag in ("<dsml", "</dsml", "<tool_call", "</tool_call", "<function_calls")
    )


def _parse(message):
    """Validate the entire native batch before dispatching any member of it."""
    if not isinstance(message, dict):
        return None
    content = message.get("content")
    if content is not None and (not isinstance(content, str) or _markup(content)):
        return None
    raw = message.get("tool_calls")
    if raw is None or raw == []:
        return (content.strip(), []) if content and content.strip() else None
    if not isinstance(raw, list):
        return None
    if len(raw) > MAX_CALLS:
        raise ValueError("Assistant reached its tool limit")
    calls, ids = [], set()
    for call in raw:
        if not isinstance(call, dict) or call.get("type", "function") != "function":
            return None
        call_id = call.get("id")
        if not isinstance(call_id, str) or not call_id or call_id in ids:
            return None
        ids.add(call_id)
        func = call.get("function")
        if not isinstance(func, dict) or not all(
            isinstance(func.get(k), str) for k in ("name", "arguments")
        ):
            return None
        calls.append(
            {
                "id": call_id,
                "type": "function",
                "function": {"name": func["name"], "arguments": func["arguments"]},
            }
        )
    return content, calls


def _messages(query, result):
    context = advisor.summary(query, result)
    sources = agent_tools.retrieve(query.question, query.trip.gate if query.trip else "")
    prompt = (
        PROMPT + "\n" + json.dumps({"journey": context, "sources": sources}, ensure_ascii=False)
    )
    messages = [{"role": "system", "content": prompt}]
    for turn in query.history:
        if equipment_advice.is_equipment_question(turn.question) or _markup(turn.answer):
            continue
        messages.extend(
            [
                {"role": "user", "content": turn.question},
                {"role": "assistant", "content": turn.answer},
            ]
        )
    messages.append({"role": "user", "content": query.question.strip()})
    return messages


def _reply(text, pending, question):
    if not pending:
        return text
    # The provider can select a draft, never authorize or commit it.
    zh = bool(re.search(r"[\u3400-\u9fff]", question))
    note = (
        "请在界面确认，当前行程尚未修改。"
        if zh
        else "Review and confirm in the app. Your trip has not changed."
    )
    if re.search(
        r"已(?:经|为你|帮你|成功|完成)*(修改|变更|更新|采纳|确认|应用|取消|换口|调整|更改)|\b(applied|confirmed|saved|updated|cancelled)\b",
        text,
        re.IGNORECASE,
    ):
        return note
    return text if note in text else f"{text}\n{note}"


def run(
    query: "Question",
    result: "Result | None",
    config: tuple[str, str, str],
    session,
    *,
    budget: usage.Budget | None = None,
) -> str:
    """One opted-in question. The caller owns all candidate state for this request."""
    if not query.share_with_model:
        raise ValueError("Model sharing is disabled")
    url, model, key = config
    options = {"max_tokens": 800}
    if url == deepseek.OPENAI:
        options = {"max_completion_tokens": 800, "store": False}
    elif url == deepseek.ENDPOINT:
        options["thinking"] = {"type": "disabled"}
    messages = _messages(query, result)
    deadline = monotonic() + TIME_BUDGET
    repaired = pending = False
    used = 0
    for index in range(MAX_ROUNDS):
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise ValueError("Assistant timed out")
        final = index == MAX_ROUNDS - 1 or used >= MAX_CALLS
        # Tool results and protocol repairs each require another provider call.
        usage.reserve("chat", budget)
        response = httpx.post(
            url,
            headers={"Authorization": f"Bearer {key}"},
            follow_redirects=False,
            timeout=min(remaining, 15),
            json={
                "model": model,
                **options,
                "messages": list(messages),
                "tools": agent_tools.TOOLS,
                "tool_choice": "none" if final else "auto",
            },
        )
        response.raise_for_status()
        reply = _parse(response.json()["choices"][0]["message"])
        if reply is None:
            if repaired or final:
                raise ValueError("Invalid assistant response")
            repaired = True
            messages[0] = {"role": "system", "content": messages[0]["content"] + REPAIR}
            continue
        text, calls = reply
        if not calls:
            return _reply(text, pending, query.question)
        used += len(calls)
        if final or used > MAX_CALLS:
            break
        messages.append({"role": "assistant", "content": text, "tool_calls": calls})
        for call in calls:
            if monotonic() >= deadline:
                raise ValueError("Assistant timed out")
            value = agent_tools.invoke(call["function"], query, result, session)
            if value.get("dismissed"):
                pending = False
            elif value.get("needs_confirmation"):
                pending = True
            messages.append(
                {
                    "role": "tool",
                    "tool_call_id": call["id"],
                    "content": json.dumps(value, ensure_ascii=False),
                }
            )
    raise ValueError("Assistant reached its tool limit")
