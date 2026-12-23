import ast
import sys
import unittest
from pathlib import Path

HELPERS = Path(__file__).resolve().parents[4] / "work" / "release-v3"


def imported_modules(file):
    tree = ast.parse(file.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            yield from (alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            # A relative import has no module to look up outside the script's own folder.
            yield node.module.split(".")[0] if node.level == 0 and node.module else "."


class IsolatedHelpersTest(unittest.TestCase):
    """lock.cjs and native-host.cjs start these scripts with `python -I`.

    Isolated mode keeps the script's folder off sys.path, so they can only
    import the standard library.
    """

    def test_helpers_started_with_isolated_python_import_only_the_standard_library(self):
        for name in ("lock.py", "registry.py"):
            modules = set(imported_modules(HELPERS / name))
            self.assertTrue(modules, name)
            self.assertEqual(modules - sys.stdlib_module_names, set(), name)


if __name__ == "__main__":
    unittest.main()
