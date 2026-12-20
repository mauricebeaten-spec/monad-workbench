"""Python access to the shared gateway. Request data travels only through stdin."""
import json
import os
from pathlib import Path
import re
import subprocess


class GatewayError(RuntimeError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def _call(action, **fields):
    request = json.dumps(dict(action=action, **fields), ensure_ascii=False).encode("utf-8")
    if len(request) > 21 * 1024 * 1024:
        raise GatewayError("AI_INPUT_TOO_LARGE")
    try:
        result = subprocess.run(
            ["node", str(Path(__file__).resolve().with_name("gateway.mjs"))],
            input=request, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            timeout=110, check=False,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        payload = json.loads(result.stdout.decode("utf-8"))
    except subprocess.TimeoutExpired:
        raise GatewayError("AI_TIMEOUT") from None
    except (OSError, ValueError):
        raise GatewayError("AI_GATEWAY_UNAVAILABLE") from None
    if not isinstance(payload, dict) or result.returncode or payload.get("ok") is not True:
        code = payload.get("error") if isinstance(payload, dict) else None
        raise GatewayError(code if isinstance(code, str) and re.fullmatch(r"AI_[A-Z0-9_]+", code) else "AI_GATEWAY_FAILED")
    return payload["result"]


def run_ai(request=None, **fields):
    return _call("runAI", request=dict(request or {}, **fields))


def list_available_models(provider):
    return _call("listAvailableModels", provider=provider)


def save_slot_preference(slot, provider, model):
    return _call("saveSlotPreference", slot=slot, provider=provider, model=model)


def get_routing():
    return _call("getRouting")


def gateway_health():
    return _call("gatewayHealth")


def gateway_privacy_audit():
    return _call("gatewayPrivacyAudit")


runAI = run_ai
listAvailableModels = list_available_models
listModels = list_available_models
saveSlotPreference = save_slot_preference
getRouting = get_routing
gatewayHealth = gateway_health
gatewayPrivacyAudit = gateway_privacy_audit

