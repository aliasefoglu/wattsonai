"""Open public demo (WATTSON_PUBLIC_DEMO=1): no login, per-visitor workspaces, blocked admin endpoints, limits."""
import asyncio
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.slow
def test_public_demo_isolates_visitors_without_login():
    helper = Path(__file__).parent / "helpers" / "public_demo_check.py"
    r = subprocess.run([sys.executable, str(helper)], capture_output=True, text=True, encoding="utf-8", timeout=600)
    assert r.returncode == 0 and "PUBLIC-DEMO-OK" in r.stdout, (r.stdout[-2000:], r.stderr[-4000:])


def test_local_app_is_not_in_demo_mode():
    from energenius import api, demo
    assert not demo.ENABLED and isinstance(api.UPLOADS, Path)
    assert any(r.path == "/docs" for r in api.app.routes)


def test_stream_heartbeat_pings_while_model_is_silent():
    from energenius.api import _heartbeat

    async def slow():
        yield "a\n"
        await asyncio.sleep(0.25)
        yield "b\n"

    async def collect():
        return [x async for x in _heartbeat(slow(), every=0.1)]

    out = asyncio.run(collect())
    assert out[0] == "a\n" and out[-1] == "b\n" and any("ping" in x for x in out[1:-1])
