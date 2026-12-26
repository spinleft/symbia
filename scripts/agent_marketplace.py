"""Build one Git-ready Codex and Claude Code marketplace. Python 3.11+."""
import argparse
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
TARGET = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target"))
BRIDGE = TARGET / "release" / ("symbia-mcp.exe" if os.name == "nt" else "symbia-mcp")
SKILLS = ("symbia-recall", "symbia-capture", "symbia-contribute")
CATALOGS = {
    "codex": ".agents/plugins/marketplace.json",
    "claude-code": ".claude-plugin/marketplace.json",
}


def https_origin(site: str) -> str:
    url = urlsplit(site)
    host = url.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    port = "" if url.port in (None, 443) else f":{url.port}"
    origin = f"https://{host}{port}"
    if not host or site not in (origin, origin + "/"):
        raise ValueError("Supply a trusted HTTPS origin without credentials, path, query or fragment")
    return origin


def collect(profiles: Path, site: str) -> tuple[dict[str, bytes], dict[str, str]]:
    """Select individual inert files, never copy a whole client kit."""
    files = {}
    versions = {}
    for host, catalog_path in CATALOGS.items():
        codex = host == "codex"
        market = profiles / host / "marketplace"
        plugin = market / "plugins/symbia"
        dest = f"plugins/{host}/symbia"
        catalog = json.loads((market / catalog_path).read_bytes())
        (entry,) = catalog["plugins"]
        if catalog["name"] != "symbia-remote" or entry["name"] != "symbia":
            raise ValueError(f"Unexpected {host} marketplace identity")
        if catalog.keys() - {"name", "owner", "plugins"} or entry.keys() - {
            "name", "source", "category", "policy"
        }:
            raise ValueError(f"Unexpected {host} marketplace fields")
        entry["source"] = {"source": "local", "path": f"./{dest}"} if codex else f"./{dest}"
        files[catalog_path] = (json.dumps(catalog, indent=2, ensure_ascii=False) + "\n").encode()

        manifest_path = ".codex-plugin/plugin.json" if codex else ".claude-plugin/plugin.json"
        data = (plugin / manifest_path).read_bytes()
        manifest = json.loads(data)
        allowed = {"name", "description", "version"}
        if codex:
            allowed.update(("skills", "mcpServers", "interface"))
            if manifest["skills"] != "./skills/" or manifest["mcpServers"] != "./.mcp.json":
                raise ValueError("Unexpected Codex component paths")
        if manifest["name"] != "symbia" or manifest.keys() - allowed:
            raise ValueError(f"Unexpected {host} plugin manifest")
        version = manifest["version"]
        if not isinstance(version, str) or not version.strip():
            raise ValueError(f"Missing {host} plugin version")
        versions[host] = version
        files[f"{dest}/{manifest_path}"] = data

        mcp = (plugin / ".mcp.json").read_bytes()
        server = {"url": f"{site}/mcp"}
        if not codex:
            server["type"] = "http"
        if json.loads(mcp) != {"mcpServers": {"symbia": server}}:
            raise ValueError(f"Unexpected {host} MCP configuration or non-canonical site URL")
        files[f"{dest}/.mcp.json"] = mcp
        for skill in SKILLS:
            path = f"skills/{skill}/SKILL.md"
            files[f"{dest}/{path}"] = (plugin / path).read_bytes()
    return files, versions


def prepare(site: str, temp: Path, bridge: Path) -> Path:
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith("SYMBIA_")}
    subprocess.run(
        [bridge.resolve(), "--prepare-clients", site],
        cwd=temp, env=env, check=True, stdout=subprocess.DEVNULL,
    )
    return temp / "symbia-clients"


def generate(site: str, output: Path, bridge: Path) -> dict[str, str]:
    site = https_origin(site)
    if output.exists():
        raise FileExistsError(f"Choose a new output directory: {output}")
    with TemporaryDirectory() as temp:
        files, versions = collect(prepare(site, Path(temp), bridge), site)
    output.mkdir(parents=True)
    for name, data in files.items():
        path = output / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as stream:
            stream.write(data)
    return versions


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", help="Trusted canonical HTTPS origin")
    parser.add_argument("--output", type=Path, default=Path("symbia-marketplace"),
                        help="New directory to create (default: symbia-marketplace)")
    parser.add_argument("--bridge", type=Path, default=BRIDGE,
                        help="Path to a trusted release build of symbia-mcp")
    args = parser.parse_args()
    try:
        result = generate(args.site, args.output, args.bridge)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print(f"{args.output.resolve()} | {args.site} | {result}")
