"""The CLI generation path runs prompts that embed scraped job descriptions.
A prompt injection there must not reach a tool, so every hardened CLI's
argv has to carry its restriction flags (see ai_agent.py's _generate_cli notes).
"""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from backend.services import ai_agent


def _argv_for(cli: str) -> list:
    """The argv _generate_cli would run, captured without spawning anything."""
    seen = {}

    class Done(Exception):
        pass

    def fake_run(cmd, **kw):
        seen["cmd"] = cmd
        raise Done

    real_run, real_which = ai_agent.subprocess.run, None
    import shutil
    real_which = shutil.which
    try:
        ai_agent.subprocess.run = fake_run
        shutil.which = lambda n: "/usr/bin/" + n
        try:
            ai_agent._generate_cli("a scraped job description", cli)
        except Done:
            pass
    finally:
        ai_agent.subprocess.run = real_run
        shutil.which = real_which
    return seen.get("cmd", [])


def test_claude_cli_is_denied_every_builtin_tool():
    argv = _argv_for("claude")
    assert "--allowedTools=" in argv, "nothing may be allowed"
    denied = next(a for a in argv if a.startswith("--disallowedTools="))
    for tool in ("Bash", "Write", "Edit", "Read", "WebFetch", "Task"):
        assert tool in denied, f"{tool} must be denied to the CLI"
    # The flags must bind their values with `=`; a space-separated variadic
    # flag swallows the prompt and parses its words as deny rules.
    assert not any(a in ("--allowedTools", "--disallowedTools") for a in argv)


def test_codex_cli_stays_read_only():
    argv = _argv_for("codex")
    assert argv[argv.index("--sandbox") + 1] == "read-only"


def test_prompt_is_passed_as_one_argv_entry_not_a_shell_string():
    # argv (not shell=True) is what stops a JD's backticks/semicolons running.
    argv = _argv_for("claude")
    assert argv[-1] == "a scraped job description"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn(); print("ok", name)
