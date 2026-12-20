"""Canonical enterprise-to-Umi wire format. No free text or enterprise IDs."""
import json
from datetime import datetime
from pathlib import Path

from .values import fields, pattern, require

SPEC = json.loads(Path(__file__).with_suffix(".json").read_text(encoding="utf-8"))
TASK = SPEC["umi_task"]
FOR_DOMAIN = {case["properties"]["source_domain"]["const"]: case["properties"] for case in TASK["oneOf"]}


def validate_key(name, value):
    require(name in SPEC["primary_keys"], "primary_key")
    regex = SPEC["contract_id_pattern" if name == "contract_id" else "uuid4_pattern"]
    return pattern(value, regex, "primary_key")


def validate_task(task):
    fields(task, " ".join(TASK["required"]))
    require(all(type(v) is str for v in task.values()), "umi_task")
    case = FOR_DOMAIN.get(task["source_domain"])
    require(case and task["codename_summary"] in case["codename_summary"]["enum"], "umi_summary")
    pattern(task["deep_link"], case["deep_link"]["pattern"], "umi_link")
    due = pattern(task["due_at"], TASK["properties"]["due_at"]["pattern"], "umi_due")
    datetime.fromisoformat(due[:-1])
    return dict(task)
