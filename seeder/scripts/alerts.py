"""
Alert delivery for the JD canary and the quality report: Telegram
(CANARY_TELEGRAM_BOT_TOKEN + CANARY_TELEGRAM_CHAT_ID) and/or a Discord webhook
(CANARY_DISCORD_WEBHOOK). Nothing configured = nothing sent. A failed delivery is
printed to stderr and never raises: the alert must not hide the result it reports.
"""
import json
import os
import sys
import urllib.request


def _post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        r.read()


def send(text):
    """-> names of the channels the message went to."""
    sent = []
    token, chat = os.getenv("CANARY_TELEGRAM_BOT_TOKEN"), os.getenv("CANARY_TELEGRAM_CHAT_ID")
    hook = os.getenv("CANARY_DISCORD_WEBHOOK")
    targets = []
    if token and chat:
        targets.append(("telegram", f"https://api.telegram.org/bot{token}/sendMessage", {"chat_id": chat, "text": text[:4000]}))
    if hook:
        targets.append(("discord", hook, {"content": text[:1900]}))
    for name, url, payload in targets:
        try:
            _post(url, payload)
            sent.append(name)
        except Exception as e:  # noqa: BLE001 - report and carry on
            sys.stderr.write(f"alert via {name} failed: {type(e).__name__}: {e}\n")
    return sent
