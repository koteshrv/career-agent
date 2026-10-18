"""
Run config under config/ (JSON). A file in $SEEDER_CONFIG_DIR overrides the repo's copy
key by key, so a fixed pattern list or threshold can be dropped in without a code
deploy; it is read once per process, i.e. picked up by the next run. Keys starting with
'_' are comments. `python -m scripts.validate_rules` checks every file.
"""
import json
import os
from pathlib import Path
from typing import Optional

REPO_CONFIG = Path(__file__).resolve().parent.parent / "config"


def config_dirs():
    """Override dir (if set) first, then the repo's config/."""
    env = os.getenv("SEEDER_CONFIG_DIR")
    return ([Path(env)] if env else []) + [REPO_CONFIG]


def load(name: str, defaults: Optional[dict] = None) -> dict:
    """{**defaults, **config/<name>, **$SEEDER_CONFIG_DIR/<name>}; raises when no file exists and there are no defaults."""
    out, found = dict(defaults or {}), False
    for d in reversed(config_dirs()):
        p = d / name
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            out.update({k: v for k, v in data.items() if not k.startswith("_")})
            found = True
    if not found and defaults is None:
        raise FileNotFoundError(f"config/{name} not found in {', '.join(map(str, config_dirs()))}")
    return out
