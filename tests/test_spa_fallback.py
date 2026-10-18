"""Unknown /api/* paths are a JSON 404, not the SPA's index.html with a 200."""
import os

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.main import mount_spa


def _client(tmp_path):
    (tmp_path / "index.html").write_text("<html>spa</html>")
    (tmp_path / "assets").mkdir()
    app = FastAPI()

    @app.get("/api/real")
    def real():
        return {"ok": True}

    mount_spa(app, os.path.realpath(tmp_path))
    return TestClient(app)


def test_unknown_api_path_is_json_404(tmp_path):
    c = _client(tmp_path)
    for method in ("get", "post", "delete"):
        res = getattr(c, method)("/api/does-not-exist")
        assert res.status_code == 404 and res.headers["content-type"].startswith("application/json"), method
    assert c.get("/api/real").json() == {"ok": True}


def test_other_paths_still_get_the_spa(tmp_path):
    c = _client(tmp_path)
    res = c.get("/jobs/123")
    assert res.status_code == 200 and "spa" in res.text
    assert c.get("/apiary").text == "<html>spa</html>"  # only the /api/ prefix is reserved
