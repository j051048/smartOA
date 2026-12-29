"""Local read-only subset of Nexus. Source file SHA-256 prefixes are given below.

No provider, user-selected tool, store or prompt. A tool is a clause classifier.
The entire tool set runs even when a topic has no text, so gaps stay visible.
"""

import hashlib
import re
from dataclasses import dataclass


@dataclass
class Passage:
    excerpt: str
    refs: list[tuple[int, int]]
    purposes: list[str]
    score: float


def select_evidence(records, topics):
    """nexus-ai-command/nexus_backend/app/services/evidence_selection.py
    select_evidence (5dfca7a09a14). Preserve ALL occurrences on merge. One
    document, local classification, so no writer budget or model_copy needed.
    """
    unique = {}
    for record in sorted(records, key=lambda item: item.score, reverse=True):
        digest = hashlib.sha256(re.sub(r"\s+", "", record.excerpt).encode()).hexdigest()
        if not record.excerpt.strip():
            continue
        if digest in unique:
            kept = unique[digest]
            kept.purposes = list(dict.fromkeys([*kept.purposes, *record.purposes]))
            kept.refs.extend(record.refs)
        else:
            unique[digest] = Passage(record.excerpt, record.refs.copy(),
                                     record.purposes.copy(), record.score)
    # As in the original, visit the best passage for each topic first.
    ordered = {}
    for topic in topics:
        match = next((key for key, row in unique.items() if topic in row.purposes), None)
        if match:
            ordered[match] = unique[match]
    ordered.update(unique)
    return list(ordered.values())


def choices(passages, tools, *, seen=()):
    """nexus-ai-kuaiji/nexus_backend/app/agent_runtime/planner.py
    choices (2ef495691d22). Replace the accounting tool registry with six local
    readers. Include the last candidate and always schedule uncovered topics.
    """
    pending = list(dict.fromkeys(
        tool for item in passages for tool in item.purposes
        if tool in tools and tool not in seen
    ))
    return pending + [tool for tool in tools if tool not in seen and tool not in pending]


def assess(items, tools, lines, notices):
    """nexus-ai-kuaiji/nexus_backend/app/agent_runtime/verifier.py
    assess (8eb37293c8a6). Verify unique tools, allowed fields and complete
    coverage. Bind each result only to page/line IDs from this invocation.
    """
    rows = {}
    for item in items:
        tool = item["code"]
        spec = tools.get(tool)
        if not spec or tool in rows or set(item) != {"code", "level", "reason", "refs"}:
            raise ValueError("invalid contract reader")
        refs = sorted(set(item["refs"]))
        level, reason = item["level"], item["reason"]
        if level not in {"high", "medium", "low", "manual"} or (not refs and level != "manual"):
            raise ValueError("unanchored finding")
        if any(ref not in lines for ref in refs):
            raise ValueError("invalid contract reference")
        evidence = [lines[ref] for ref in refs if len(lines[ref]["text"]) <= 2000]
        if len(evidence) != len(refs) or len(evidence) > 120:
            notices.append(f"「{spec.title}」证据超出显示上限，请人工核对全部原文。")
            evidence = evidence[:120]
            if not evidence:
                level = "manual"
                reason = "原文行过长，无法完整展示，请对照原件复核本项。"
        rows[tool] = dict(code=tool, title=spec.title, level=level, reason=reason,
                          suggestion=spec.suggestion, evidence=evidence)
    if rows.keys() != tools.keys():
        raise ValueError("incomplete contract checks")
    return [rows[code] for code in tools]
