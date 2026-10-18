"""
Validates everything under config/ before a run uses it:

    python -m scripts.validate_rules        exit 1 with one line per problem

- jd_rules/*.json against config/schema.json (unknown keys are errors: a typo must not
  silently disable a check), then `node sources/fetch-detail.mjs --validate`, which
  compiles every rule (JS regexes, source types) and loads every plugin;
- jd_cleaning.json / jd_quality.json / jd_fetch.json / slicing.json against their
  shapes, and their Python regexes compiled.
Files in $SEEDER_CONFIG_DIR are checked as merged over the repo's (what a run sees).
runner.py calls check_or_exit() at startup, so a bad file stops the run loudly.
"""
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from fetcher.config import REPO_CONFIG, config_dirs, load  # noqa: E402

_TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "integer": int, "number": (int, float)}


def _is(v, t):
    if t in ("integer", "number") and isinstance(v, bool):
        return False
    return isinstance(v, _TYPES[t])


def check(value, schema, defs, where="$"):
    """JSON-Schema subset -> list of error strings."""
    if "$ref" in schema:
        schema = defs[schema["$ref"].rsplit("/", 1)[-1]]
    if "anyOf" in schema:
        tries = [check(value, s, defs, where) for s in schema["anyOf"]]
        if all(tries):
            return min(tries, key=len) if len(tries) == 1 else [f"{where}: matches none of the allowed forms ({'; '.join(t[0] for t in tries)})"]
        return []
    t = schema.get("type")
    if t and not _is(value, t):
        return [f"{where}: expected {t}, got {type(value).__name__}"]
    if "enum" in schema and value not in schema["enum"]:
        return [f"{where}: {value!r} is not one of {schema['enum']}"]
    errs = []
    if isinstance(value, dict):
        errs += [f"{where}: missing required key {k!r}" for k in schema.get("required", []) if k not in value]
        props, extra = schema.get("properties", {}), schema.get("additionalProperties", True)
        for k, v in value.items():
            if k.startswith("_"):
                continue
            if k in props:
                errs += check(v, props[k], defs, f"{where}.{k}")
            elif extra is False:
                errs.append(f"{where}: unknown key {k!r}")
            elif isinstance(extra, dict):
                errs += check(v, extra, defs, f"{where}.{k}")
    if isinstance(value, list):
        if len(value) < schema.get("minItems", 0):
            errs.append(f"{where}: needs at least {schema['minItems']} item(s)")
        if "items" in schema:
            for i, v in enumerate(value):
                errs += check(v, schema["items"], defs, f"{where}[{i}]")
    return errs


def _schema():
    return json.loads((REPO_CONFIG / "schema.json").read_text(encoding="utf-8"))


def rule_files():
    """{file name: path}, override dir winning per file (as sources/config.mjs resolves them)."""
    out = {}
    for d in reversed(config_dirs()):
        for p in sorted((d / "jd_rules").glob("*.json")):
            out[p.name] = p
    return out


def validate_rules(node=True):
    s = _schema()
    errs = []
    for name, p in rule_files().items():
        try:
            rule = json.loads(p.read_text(encoding="utf-8"))
        except ValueError as e:
            errs.append(f"jd_rules/{name}: not JSON: {e}")
            continue
        errs += [f"jd_rules/{name}: {e}" for e in check(rule, s["files"]["jd_rules"], s["defs"])]
        if isinstance(rule, dict) and rule.get("id") != name[:-5]:
            errs.append(f"jd_rules/{name}: \"id\" must be {name[:-5]!r}")
        if isinstance(rule, dict) and rule.get("plugin") and not (ROOT / "sources" / "detail" / f"{name[:-5]}.mjs").exists():
            errs.append(f"jd_rules/{name}: \"plugin\": true but sources/detail/{name[:-5]}.mjs does not exist")
    if node and not errs:
        errs += _node_validate()
    return errs


def _node_validate():
    if not shutil.which("node"):
        return ["node not found: cannot compile jd_rules (JS regexes, plugins)"]
    r = subprocess.run(["node", str(ROOT / "sources" / "fetch-detail.mjs"), "--validate"], cwd=str(ROOT),
                       capture_output=True, text=True, timeout=60)
    try:
        out = json.loads(r.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return [f"node --validate failed: {(r.stderr or r.stdout).strip()[:300]}"]
    return [] if out.get("ok") else [f"node --validate: {out.get('error')}"]


def validate_python_configs():
    s = _schema()
    errs = []
    for name, shape in s["files"].items():
        if name == "jd_rules":
            continue
        try:
            data = load(name)
        except (FileNotFoundError, ValueError) as e:
            errs.append(f"{name}: {e}")
            continue
        errs += [f"{name}: {e}" for e in check(data, shape, s["defs"])]
    for name, lists in (("jd_cleaning.json", lambda d: d.items()),
                        ("jd_quality.json", lambda d: [("signals", d.get("signals", []))] + list(d.get("patterns", {}).items()))):
        try:
            data = load(name)
        except (FileNotFoundError, ValueError):
            continue
        for key, pats in lists(data):
            for i, p in enumerate(pats if isinstance(pats, list) else []):
                try:
                    re.compile(p)
                except (re.error, TypeError) as e:
                    errs.append(f"{name}: {key}[{i}]: bad regex: {e}")
    return errs


def validate_all(node=True):
    return validate_python_configs() + validate_rules(node)


def check_or_exit(node=True):
    errs = validate_all(node)
    if errs:
        sys.stderr.write("config validation failed:\n" + "\n".join(f"  {e}" for e in errs) + "\n")
        raise SystemExit(1)


def main(argv=None):
    errs = validate_all()
    if errs:
        print("\n".join(errs))
        return 1
    print(f"config OK: {len(rule_files())} jd_rules, cleaning/quality/fetch/slicing ({', '.join(map(str, config_dirs()))})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
