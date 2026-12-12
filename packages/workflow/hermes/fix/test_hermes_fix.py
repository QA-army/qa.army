import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location("hermes_fix", Path(__file__).parent / "hermes-fix.py")
HERMES_FIX = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(HERMES_FIX)


class TestHermesFixMonorepo(unittest.TestCase):
    def test_giant_file_search_and_compact_hunks(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "nx.json").write_text("{}")
            (root / "apps/web/src/analytics").mkdir(parents=True)
            (root / "libraries/shared").mkdir(parents=True)
            (root / ".github/workflows").mkdir(parents=True)
            (root / ".github/workflows/ci.yml").write_text("name: ci\n")

            # > 250 KB file (exceeds legacy 200 KB cap)
            padding = "\n".join(f"export const filler_{i} = {i};" for i in range(9500))
            target_file = root / "apps/web/src/analytics/Table.tsx"
            target_content = (
                padding
                + "\nexport function applyFilter(rows: any[]) {\n  return rows.map((r) => r.heavyClone());\n}\n"
            )
            self.assertGreater(len(target_content.encode("utf-8")), 250_000)
            target_file.write_text(target_content)
            (root / "libraries/shared/helpers.ts").write_text("export const ok = true;\n")

            job = {
                "ref": {"jobId": "fix_" + "a" * 32, "claimId": "vfc_" + "b" * 32},
                "snapshotDir": str(root),
                "material": {
                    "job": {"id": "fix_" + "a" * 32, "repository": "acme/giant-monorepo", "target_mode": "DEFAULT_BRANCH", "base_branch": "main", "base_sha": "a" * 40},
                    "failure": {"run_id": "run_1", "test": {}, "outcome_summary": "Memory spike", "failed_steps": []},
                    "bug_evidence": {
                        "observedUrlPath": "/analytics",
                        "performance": {"inpMs": 1020, "loafCulpritScript": "/assets/Table.js"},
                        "consoleLines": ["LoAF 940ms at Table.tsx:9502"],
                        "networkLines": [],
                    },
                    "files": [],
                    "policy": {"max_files": 5, "max_changed_lines": 200},
                },
            }

            tools = HERMES_FIX.FixTools(job)
            failure = tools.read_failure()
            self.assertIn("nx.json", failure["monorepo_map"]["markers"])
            self.assertIn("apps/web", failure["monorepo_map"]["workspaces"])
            self.assertIn("apps/web/src/analytics/Table.tsx", failure["seed_files"])

            search_res = tools.search_code("heavyClone")
            self.assertTrue(any("Table.tsx" in line for line in search_res["matches"]))

            slice_res = tools.read_file_slice("apps/web/src/analytics/Table.tsx", 9495, 9510)
            self.assertIn("heavyClone", slice_res["content"])

            with self.assertRaises(ValueError):
                tools.read_file_slice(".github/workflows/ci.yml", 1, 10)

            tools.stage_hunk(
                "apps/web/src/analytics/Table.tsx",
                "  return rows.map((r) => r.heavyClone());",
                "  return rows;",
            )
            submit = tools.submit_fix("Avoid full row clone during filter")
            self.assertEqual(submit["status"], 202)
            payload_json = json.dumps(tools.result)
            self.assertLess(len(payload_json.encode("utf-8")), 16_384)
            self.assertEqual(tools.result["format"], "hunks")
            self.assertEqual(
                tools.result["files"][0]["baseSha256"],
                hashlib.sha256(target_content.encode("utf-8")).hexdigest(),
            )


if __name__ == "__main__":
    unittest.main()
