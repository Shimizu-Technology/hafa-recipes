"""The API workflow runs when a Baby app file the API tests read changes, not only when api/ does (#1001)."""
import re
from fnmatch import fnmatch
from pathlib import Path

import yaml

REPOSITORY = Path(__file__).resolve().parents[2]
READ = re.compile(r"""parents\[2\]\s*/\s*(["'])(baby-mobile/.+?)\1""")


def test_every_baby_app_file_an_api_test_reads_runs_the_api_workflow():
    read = {path for test in (REPOSITORY / "api/tests").glob("*.py") for _, path in READ.findall(test.read_text())}
    assert "baby-mobile/lib/family.ts" in read, read
    workflow = yaml.safe_load((REPOSITORY / ".github/workflows/ci.yml").read_text())
    # YAML 1.1 reads the bare key `on` as true.
    triggers = workflow.get("on", workflow.get(True))
    for event in ("pull_request", "push"):
        patterns = triggers[event]["paths"]
        missing = sorted(path for path in read if not any(fnmatch(path, pattern) for pattern in patterns))
        assert not missing, (event, missing)


def test_a_read_is_found_in_either_quotes():
    for quote in "\"'":
        assert READ.findall(f"Path(__file__).parents[2] / {quote}baby-mobile/lib/x.ts{quote}") == [(quote, "baby-mobile/lib/x.ts")]
