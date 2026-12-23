import re
import unittest
from pathlib import Path

INSTALL = Path(__file__).resolve().parents[1] / "Install.cmd"


class InstallCmdTest(unittest.TestCase):
    """Install.cmd is only read here, never started."""

    def test_own_folder_is_resolved_before_the_working_directory_changes(self):
        # Started as `"Gemini Pet\Install.cmd"`, cmd expands %~dp0 against the current
        # directory each time, so after `cd` it names the folder twice.
        lines = INSTALL.read_text(encoding="utf-8").splitlines()
        change = next(index for index, line in enumerate(lines) if re.match(r"\s*(cd|chdir|pushd)\b", line, re.I))
        late = [line for line in lines[change + 1:] if re.search(r"%~[a-z]*0", line, re.I)]
        self.assertEqual(late, [])


if __name__ == "__main__":
    unittest.main()
