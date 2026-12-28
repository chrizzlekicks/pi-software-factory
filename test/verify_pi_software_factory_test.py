import json
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SOURCE = Path(__file__).resolve().parents[1]
SCRIPT = SOURCE / ".pi/skills/verify-pi-software-factory/verify.py"


class VerifyTimeoutTest(unittest.TestCase):
    def test_timeout_preserves_partial_output_and_state_before_cleanup(self):
        for stdout, stderr in ((b'partial \xff', None), (None, b'partial error')):
            with self.subTest(stdout=stdout, stderr=stderr), tempfile.TemporaryDirectory() as temp:
                evidence = Path(temp) / "evidence"
                timeout = subprocess.TimeoutExpired("pi", 30, output=stdout, stderr=stderr)
                real_run = subprocess.run

                def run(command, *args, **kwargs):
                    if command[0] == "/fake/pi":
                        raise timeout
                    return real_run(command, *args, **kwargs)

                with patch.object(sys, "argv", [str(SCRIPT), "status", str(SOURCE), str(evidence)]), \
                     patch("shutil.which", return_value="/fake/pi"), \
                     patch("subprocess.run", side_effect=run):
                    with self.assertRaises(subprocess.TimeoutExpired):
                        runpy.run_path(str(SCRIPT), run_name="__main__")
                self.assertEqual((evidence / "status-stdout.jsonl").read_bytes(), stdout or b"")
                self.assertEqual((evidence / "status-stderr.txt").read_bytes(), stderr or b"")
                state = json.loads((evidence / "status-state.json").read_text())
                self.assertTrue(state["timed_out"])
                self.assertIsNone(state["exit_code"])
                self.assertEqual(state["before"], state["after"])
                self.assertTrue(state["after"]["head"])
                launch = json.loads((evidence / "status-launch.json").read_text())
                self.assertFalse(Path(launch["cwd"]).exists())
                self.assertTrue((evidence / "status-request.jsonl").exists())


if __name__ == "__main__":
    unittest.main()
