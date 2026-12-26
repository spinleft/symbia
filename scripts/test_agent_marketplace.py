"""Run with a release symbia-mcp on disk. Does not install plugins or use the network."""
import json
import tempfile
import unittest
from pathlib import Path

import agent_marketplace as market

SITE = "https://community.example.org"


class MarketplaceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_dual_marketplace(self):
        output = self.root / "git-root"
        versions = market.generate(SITE + "/", output, market.BRIDGE)
        expected = set()
        for host, index in market.CATALOGS.items():
            codex = host == "codex"
            expected.add(output / index)
            catalog = json.loads((output / index).read_bytes())
            self.assertEqual(catalog["name"], "symbia-remote")
            (entry,) = catalog["plugins"]
            source = entry["source"]
            plugin = output / (source["path"] if codex else source)
            self.assertEqual(plugin, output / "plugins" / host / "symbia")
            manifest = plugin / (".codex-plugin" if codex else ".claude-plugin") / "plugin.json"
            data = json.loads(manifest.read_bytes())
            self.assertEqual(versions[host], data["version"])
            self.assertNotIn("hooks", data)
            mcp = plugin / ".mcp.json"
            server = {"url": SITE + "/mcp"}
            if not codex:
                server["type"] = "http"
            self.assertEqual(json.loads(mcp.read_bytes()), {"mcpServers": {"symbia": server}})
            expected.update((manifest, mcp))
            for name in ("symbia-recall", "symbia-capture", "symbia-contribute"):
                skill = plugin / "skills" / name / "SKILL.md"
                expected.add(skill)
                self.assertIn(f"name: {name}\n", skill.read_text(encoding="utf-8"))
        self.assertEqual({p for p in output.rglob("*") if p.is_file()}, expected)
        self.assertEqual(len(expected), 12)
        with self.assertRaises(FileExistsError):
            market.generate(SITE, output, market.BRIDGE)

    def test_reject_non_origins(self):
        for site in ("http://localhost", "https://user@host", SITE + "/mcp",
                     SITE + "?key=secret", SITE + "#fragment", "https://", SITE + ":invalid"):
            with self.subTest(site=site), self.assertRaises(ValueError):
                market.https_origin(site)

    def test_reject_embedded_headers_and_hooks(self):
        profiles = market.prepare(SITE, self.root, market.BRIDGE)
        plugin = profiles / "codex/marketplace/plugins/symbia"
        mcp = plugin / ".mcp.json"
        original = mcp.read_bytes()
        data = json.loads(original)
        data["mcpServers"]["symbia"]["headers"] = {"Authorization": "dummy"}
        mcp.write_text(json.dumps(data), encoding="utf-8")
        with self.assertRaises(ValueError):
            market.collect(profiles, SITE)
        mcp.write_bytes(original)
        manifest = plugin / ".codex-plugin/plugin.json"
        data = json.loads(manifest.read_bytes())
        data["hooks"] = "./hooks.json"
        manifest.write_text(json.dumps(data), encoding="utf-8")
        with self.assertRaises(ValueError):
            market.collect(profiles, SITE)


if __name__ == "__main__":
    unittest.main()
