"""Tests for the benchmark's data files and entry point. Run: python -m unittest discover -s bench/scripts -p "test_*.py"

None of these touch the GPU or load a model.
"""
import copy
import functools
import http.server
import json
import subprocess
import sys
import threading
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
BENCH = HERE.parent
sys.path.insert(0, str(HERE))
import promptsets as ps  # noqa: E402


class Shipped(unittest.TestCase):
    def test_every_shipped_file_validates(self):
        for n in ps.builtin("prompts"):
            ps.load_prompts(n)
        for n in ps.builtin("approaches"):
            ps.load_approach(n)

    def test_every_approach_finds_its_prompts(self):
        groups = {g for n in ps.builtin("prompts") for g in ps.load_prompts(n).data["groups"]}
        for n in ps.builtin("approaches"):
            for st in ps.load_approach(n).data["steps"]:
                self.assertIn(st["group"], groups)

    def test_shipped_prompts_are_distinct(self):
        texts = [p.text for n in ps.builtin("prompts") for g in ps.load_prompts(n).data["groups"].values()
                 for p in ps.expand_group(g)]
        self.assertEqual(len(texts), len(set(texts)))


class Schema(unittest.TestCase):
    def good(self):
        return copy.deepcopy(ps.load_prompts("chat-throughput").data)

    def test_rejects_bad_prompt_sets(self):
        d = self.good()
        d["schema"] = "x"
        self.assertTrue(ps.validate_prompts(d, False))
        d = self.good()
        d["groups"]["chat"]["prompts"] = []
        self.assertTrue(ps.validate_prompts(d, False))
        d = self.good()
        d["groups"] = {"g": {"kind": "rename", "template": "{from} {to} {source}",
                             "items": [{"file": "edit-1.rs", "from": "a", "to": "b"}]}}
        self.assertTrue(ps.validate_prompts(d, True), "a URL file must not read local files")
        self.assertFalse(ps.validate_prompts(d, False))

    def test_rejects_bad_approach(self):
        d = copy.deepcopy(ps.load_approach("website").data)
        d["steps"][0]["max_tokens"] = 0
        d["headline"] = "nope"
        self.assertEqual(len(ps.validate_approach(d)), 2)


class Reply(unittest.TestCase):
    def test_checks(self):
        self.assertTrue(ps.html_complete("```html\n<html></html>\n```"))
        self.assertFalse(ps.html_complete("```html\n<html>"))
        p = ps.Prompt("x", "fn b() {}")
        self.assertTrue(ps.rename_correct(p, "```rust\nfn b() {}\n```"))
        self.assertFalse(ps.rename_correct(p, "```rust\nfn a() {}\n```"))


class Url(unittest.TestCase):
    def test_load_from_url_records_source_and_hash(self):
        handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(BENCH))
        handler.log_message = lambda *a, **k: None
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            url = f"http://127.0.0.1:{srv.server_address[1]}/prompts/website-landing.json"
            got = ps.load_prompts(url)
            local = ps.load_prompts("website-landing")
            self.assertEqual((got.origin, got.source, got.sha256), ("url", url, local.sha256))
        finally:
            srv.shutdown()

    def test_plain_http_refused(self):
        with self.assertRaises(ps.SchemaError):
            ps.load_prompts("http://example.com/x.json")


class Cli(unittest.TestCase):
    def run_bench(self, *a):
        return subprocess.run([sys.executable, str(HERE / "bench.py"), *a], capture_output=True, text=True)

    def test_list_and_dry_run(self):
        self.assertIn("website", self.run_bench("--list").stdout)
        r = self.run_bench("--approach", "website", "--prompts", "website-landing", "--engines", "nekko,basalt",
                           "--model", "qwen3.8-27b", "--dry-run")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("cap 20000 tokens", r.stdout)

    def test_unknown_engine_is_an_error(self):
        r = self.run_bench("--engines", "nope", "--model", "qwen3.8-27b", "--dry-run")
        self.assertEqual(r.returncode, 2)

    def test_repeated_prompt_is_refused(self):
        import tempfile
        d = copy.deepcopy(ps.load_prompts("chat-throughput").data)
        d["name"] = "dup"
        d["groups"]["chat"]["prompts"] = ["same", "same"]
        with tempfile.TemporaryDirectory() as t:
            f = Path(t) / "dup.json"
            f.write_text(json.dumps(d), encoding="utf-8")
            r = self.run_bench("--approach", "chat", "--prompts", str(f), "--engines", "nekko",
                               "--model", "qwen3.8-27b", "--dry-run")
        self.assertEqual(r.returncode, 2)
        self.assertIn("same prompt twice", r.stderr)


if __name__ == "__main__":
    unittest.main()
