"""Run pytest with a deadline that stays armed through interpreter shutdown."""

import faulthandler
import os
import sys


def main() -> int:
    # Keep the original stderr open even when pytest captures fd 2.
    diagnostics = os.fdopen(os.dup(sys.stderr.fileno()), "w")
    faulthandler.dump_traceback_later(float(sys.argv[1]), file=diagnostics, exit=True)

    # Arm the timer before pytest and its plugins are imported.
    import pytest

    return pytest.main(sys.argv[2:])


if __name__ == "__main__":
    raise SystemExit(main())
