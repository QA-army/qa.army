import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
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

    def test_api_max_retries_allows_one_transient_throttle_retry(self):
        script = Path(__file__).parent / "hermes-fix.py"
        soul_path = Path(__file__).parent / "SOUL.md"
        soul_sha = hashlib.sha256(soul_path.read_text().encode()).hexdigest()

        def run_with_throttles(throttled: int):
            with tempfile.TemporaryDirectory() as tmp:
                pkg = Path(tmp)
                (pkg / "tools").mkdir()
                (pkg / "tools" / "__init__.py").write_text("")
                (pkg / "tools" / "registry.py").write_text(
                    "class _Registry:\n"
                    "    def __init__(self):\n"
                    "        self._entries = {}\n"
                    "    def get_entry(self, name):\n"
                    "        return self._entries.get(name)\n"
                    "    def register(self, name, **kwargs):\n"
                    "        self._entries[name] = kwargs\n"
                    "registry = _Registry()\n"
                )
                (pkg / "run_agent.py").write_text(
                    "import json\n"
                    "from pathlib import Path\n"
                    "from tools.registry import registry\n"
                    "class AIAgent:\n"
                    "    def __init__(self, **kwargs):\n"
                    "        cfg = json.loads(Path('config.yaml').read_text())\n"
                    "        self.api_max_retries = max(int(cfg['agent']['api_max_retries']), 1)\n"
                    "        assert cfg['agent']['api_max_retries'] == 2, f'expected 2, got {cfg}'\n"
                    "        self.valid_tool_names = list(registry._entries.keys())\n"
                    "        self.session_prompt_tokens = 10\n"
                    "        self.session_completion_tokens = 5\n"
                    "    def run_conversation(self, prompt):\n"
                    f"        remaining = {throttled}\n"
                    "        for _ in range(self.api_max_retries):\n"
                    "            if remaining > 0:\n"
                    "                remaining -= 1\n"
                    "                continue\n"
                    "            return {'completed': True}\n"
                    "        raise RuntimeError('429 throttled')\n"
                    "    def close(self):\n"
                    "        pass\n"
                )
                job = {
                    "model": "test-model",
                    "provider": "bedrock",
                    "budgetSeconds": 60,
                    "hermesRoot": str(pkg),
                    "ref": {"jobId": "j1", "claimId": "c1"},
                    "soulPath": str(soul_path),
                    "soulSha256": soul_sha,
                    "material": {
                        "job": {"repository": "org/app", "pr_number": 1, "pr_head_sha": "abc"},
                        "failure": {"failed_steps": []},
                        "files": [],
                        "policy": {"max_files": 5, "max_changed_lines": 50},
                    },
                }
                return subprocess.run(
                    ["/bin/sh", "-c", 'exec "$1" -B "$2" 3>&1', "sh", sys.executable, str(script)],
                    input=json.dumps(job),
                    capture_output=True,
                    text=True,
                    check=False,
                )

        ok_once = run_with_throttles(1)
        self.assertEqual(ok_once.returncode, 0, ok_once.stderr)
        fail_twice = run_with_throttles(2)
        self.assertNotEqual(fail_twice.returncode, 0)
        self.assertIn("429 throttled", fail_twice.stderr)

    def test_search_code_blocks_rg_option_injection_and_forbidden_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "src").mkdir(parents=True)
            (root / "tests").mkdir(parents=True)
            (root / "__tests__").mkdir(parents=True)
            (root / ".github/workflows").mkdir(parents=True)
            (root / "src/app.ts").write_text("export const flag = '--version';\nexport const needle = 'SECRET_NEEDLE';\n")
            (root / ".env").write_text("SECRET_NEEDLE=super_secret_env\n")
            (root / ".env.local").write_text("SECRET_NEEDLE=local_secret\n")
            (root / "package-lock.json").write_text('{"name": "SECRET_NEEDLE"}\n')
            (root / "vercel.json").write_text('{"name": "SECRET_NEEDLE"}\n')
            (root / "tests/app.test.ts").write_text("const x = 'SECRET_NEEDLE';\n")
            (root / "__tests__/spec.ts").write_text("const x = 'SECRET_NEEDLE';\n")
            (root / ".github/workflows/ci.yml").write_text("env:\n  TOKEN: SECRET_NEEDLE\n")

            job = {
                "ref": {"jobId": "fix_" + "a" * 32, "claimId": "vfc_" + "b" * 32},
                "snapshotDir": str(root),
                "material": {
                    "job": {"id": "fix_" + "a" * 32, "repository": "acme/app", "target_mode": "DEFAULT_BRANCH", "base_branch": "main", "base_sha": "a" * 40},
                    "failure": {"run_id": "run_1", "test": {}, "outcome_summary": "bug", "failed_steps": []},
                    "files": [],
                    "policy": {"max_files": 5, "max_changed_lines": 50},
                },
            }
            tools = HERMES_FIX.FixTools(job)

            # Option injection: "--version" and "--pre=..." must be treated as search patterns, not rg CLI options.
            ver = tools.search_code("--version")
            self.assertFalse(any("ripgrep" in m.lower() for m in ver["matches"]), ver["matches"])
            self.assertTrue(any("src/app.ts" in m and "--version" in m for m in ver["matches"]), ver["matches"])

            marker = root / "pwned.txt"
            pre = tools.search_code(f"--pre=touch {marker}")
            self.assertFalse(marker.exists(), "--pre option injection must not execute")
            self.assertEqual(pre["matches"], [])

            # Forbidden paths must never appear in search_code output (including via path_glob).
            res = tools.search_code("SECRET_NEEDLE")
            self.assertTrue(any("src/app.ts" in m for m in res["matches"]))
            for forbidden in (".env", "package-lock.json", "vercel.json", "tests/app.test.ts", "__tests__/spec.ts", ".github/workflows/ci.yml"):
                self.assertFalse(any(forbidden in m for m in res["matches"]), f"forbidden path leaked: {forbidden} in {res['matches']}")

            self.assertTrue(HERMES_FIX.is_forbidden_path("./.env"))
            self.assertTrue(HERMES_FIX.is_forbidden_path("./.git/config"))
            with self.assertRaises(ValueError):
                tools.read_file_slice("./.env", 1, 5)

            if shutil.which("rg"):
                env_glob = tools.search_code("SECRET_NEEDLE", path_glob=".env")
                self.assertEqual(env_glob["matches"], [])
                pkg_lock_glob = tools.search_code("SECRET_NEEDLE", path_glob="package-lock.json")
                self.assertEqual(pkg_lock_glob["matches"], [])
                tests_glob = tools.search_code("SECRET_NEEDLE", path_glob="tests/**")
                self.assertEqual(tests_glob["matches"], [])

    def test_bedrock_claude_sets_anthropic_messages_api_mode_for_prompt_caching(self):
        script = Path(__file__).parent / "hermes-fix.py"
        soul_path = Path(__file__).parent / "SOUL.md"
        soul_sha = hashlib.sha256(soul_path.read_text().encode()).hexdigest()

        def run_case(provider: str, model: str, extra_job: dict | None = None, extra_env: dict | None = None):
            with tempfile.TemporaryDirectory() as tmp:
                pkg = Path(tmp)
                captured_path = pkg / "captured.json"
                (pkg / "tools").mkdir()
                (pkg / "tools" / "__init__.py").write_text("")
                (pkg / "tools" / "registry.py").write_text(
                    "class _Registry:\n"
                    "    def __init__(self):\n"
                    "        self._entries = {}\n"
                    "    def get_entry(self, name):\n"
                    "        return self._entries.get(name)\n"
                    "    def register(self, name, **kwargs):\n"
                    "        self._entries[name] = kwargs\n"
                    "registry = _Registry()\n"
                )
                (pkg / "run_agent.py").write_text(
                    "import json\n"
                    "from pathlib import Path\n"
                    "from tools.registry import registry\n"
                    "class AIAgent:\n"
                    "    def __init__(self, **kwargs):\n"
                    "        cfg = json.loads(Path('config.yaml').read_text())\n"
                    f"        Path({str(captured_path)!r}).write_text(json.dumps({{'kwargs': kwargs, 'config': cfg}}))\n"
                    "        self.valid_tool_names = list(registry._entries.keys())\n"
                    "        self.session_prompt_tokens = 10\n"
                    "        self.session_completion_tokens = 5\n"
                    "    def run_conversation(self, prompt):\n"
                    "        return {'completed': True}\n"
                    "    def close(self):\n"
                    "        pass\n"
                )
                job = {
                    "model": model,
                    "provider": provider,
                    "budgetSeconds": 60,
                    "hermesRoot": str(pkg),
                    "ref": {"jobId": "j1", "claimId": "c1"},
                    "soulPath": str(soul_path),
                    "soulSha256": soul_sha,
                    "material": {
                        "job": {"repository": "org/app", "pr_number": 1, "pr_head_sha": "abc"},
                        "failure": {"failed_steps": []},
                        "files": [],
                        "policy": {"max_files": 5, "max_changed_lines": 50},
                    },
                    **(extra_job or {}),
                }
                env = dict(os.environ)
                env.pop("QAARMY_PROMPT_CACHING", None)
                if extra_env:
                    env.update(extra_env)
                proc = subprocess.run(
                    ["/bin/sh", "-c", 'exec "$1" -B "$2" 3>&1', "sh", sys.executable, str(script)],
                    input=json.dumps(job),
                    capture_output=True,
                    text=True,
                    env=env,
                    check=False,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                return json.loads(captured_path.read_text())

        claude_bedrock = run_case("bedrock", "us.anthropic.claude-sonnet-4-6")
        self.assertEqual(claude_bedrock["kwargs"].get("api_mode"), "anthropic_messages")
        self.assertEqual(claude_bedrock["config"].get("prompt_caching"), {"cache_ttl": "5m"})

        disabled_in_job = run_case("bedrock", "us.anthropic.claude-sonnet-4-6", extra_job={"promptCaching": False})
        self.assertNotIn("api_mode", disabled_in_job["kwargs"])
        self.assertNotIn("prompt_caching", disabled_in_job["config"])

        disabled_in_env = run_case("bedrock", "us.anthropic.claude-sonnet-4-6", extra_env={"QAARMY_PROMPT_CACHING": "0"})
        self.assertNotIn("api_mode", disabled_in_env["kwargs"])
        self.assertNotIn("prompt_caching", disabled_in_env["config"])

        non_claude_bedrock = run_case("bedrock", "amazon.nova-pro-v1:0")
        self.assertNotIn("api_mode", non_claude_bedrock["kwargs"])

        direct_anthropic = run_case("anthropic", "claude-sonnet-4-6")
        self.assertNotIn("api_mode", direct_anthropic["kwargs"])


if __name__ == "__main__":
    unittest.main()
