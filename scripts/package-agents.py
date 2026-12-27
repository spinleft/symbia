"""Bundle a release bridge and inert client examples. Requires Python 3.11+."""
import json
import os
import platform
import shutil
import subprocess
import sys
import tomllib
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
WIN = os.name == "nt"
BRIDGE = "symbia-mcp.exe" if WIN else "symbia-mcp"
EXAMPLE = "https://symbia.invalid"
START = """# Symbia · Agent 接入包

1. 解压到可信的本机目录。在此目录打开终端，用你的 Symbia 站点根地址执行下列命令。示例域名保留给演示，无法用于实际连接。

   ```
   {command} --prepare-clients https://symbia.invalid
   ```

2. 从新生成的 `symbia-clients/INSTALL.md` 或本站「连接 Agent」页面复制对应的一句话，助手会从链接读取接入步骤。若无法访问链接，将对应客户端目录交给助手并让它读取 `INSTALL.txt`。完整插件已附带的 MCP 和 Skill 无需再安装。
3. 只添加一个 symbia 服务。支持 OAuth 的助手会在原连接上主动申请读写私密经验和提交待审草稿的权限。请按需勾选，勿把令牌粘贴到聊天或共享配置。用 `search_knowledge` 验证公开检索，授权后用 `get_agent_policy` 核实可用操作。投稿草稿需由本人确认才会发布。
4. WorkBuddy 可以逐个上传 `workbuddy-skills/` 中的三个 ZIP。若必须使用本地 stdio 桥，将 command 设为本地程序的可信绝对路径。Codex 本地桥可单独运行 `{command} --prepare-plugin`。勿和同一个远程服务重复安装。

## 更新接入包

日常读取结果会附上本站最新的工作流。若助手缓存了工具列表，可通过 `get_symbia_workflow` 查询当前公开读取目录，用 `read_symbia` 调用获准的公开查询。无需为此重装插件。只有维护本地组件时才需要以下步骤。

站点启用签名后，先通过独立渠道核对发布方的 Ed25519 公钥。将 SITE 换成站点根地址，AGENT 换成客户端目录名（如 codex），DIR 换成新的专用目录，HEX 换成公钥的 64 位十六进制字符串。请按需分别运行以下命令。

```sh
{command} --sync-client SITE AGENT DIR --trust-key HEX
{command} --check-client DIR
{command} --update-client DIR
```

定时运行检查或更新时，可在对应命令末尾加 `--if-due`。接管旧版专用包需先备份、检查差异并获得本人同意，再在首次同步命令末尾加 `--adopt`。不要指定整个工作区或客户端配置目录。站点未启用签名时，请从原站点下载新包，手动核对来源和差异。

上述命令只维护 DIR 中的接入包。独立技能可用 `{command} --sync-skills DIR SKILL_ROOT` 同步到目标技能目录。经本人同意后，可在支持 SessionStart 的宿主中单独配置 `{command} --session-check DIR` 按七天间隔检查更新。更新后按客户端说明刷新插件或同步独立技能，重载并重新自检。若已有上一份备份，可用 `{command} --rollback-client DIR` 恢复上一份源包，再按宿主方式恢复插件或技能。已从 Git 插件市场安装时，在宿主内更新原市场和插件，避免重复安装。

The examples use a reserved domain. Generate a fresh set with your trusted origin, then follow the README for your host. No credentials or user profiles are bundled.
"""


def package():
    system = {"win32": "windows", "darwin": "macos", "linux": "linux"}[sys.platform]
    arch = platform.machine().lower()
    arch = {"amd64": "x64", "x86_64": "x64", "aarch64": "arm64"}.get(arch, arch)
    target = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target")).resolve()
    bridge = target / "release" / BRIDGE
    if not bridge.is_file():
        raise SystemExit("Run cargo build --locked --release -p symbia-mcp first.")
    dest = target / "packages"
    dest.mkdir(parents=True, exist_ok=True)
    name = f"symbia-agents-{system}-{arch}"
    with TemporaryDirectory(dir=dest) as staging:
        folder = Path(staging) / name
        examples = folder / "examples"
        examples.mkdir(parents=True)
        shutil.copy2(bridge, folder / BRIDGE)
        shutil.copy2(ROOT / "LICENSE", folder / "LICENSE")
        command = (".\\" if WIN else "./") + BRIDGE
        (folder / "README.md").write_text(START.format(command=command), encoding="utf-8")
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith("SYMBIA_")}
        subprocess.run([bridge, "--prepare-clients", EXAMPLE], cwd=examples, env=env, check=True)
        profiles = examples / "symbia-clients"
        wb = profiles / "workbuddy"
        subprocess.run([sys.executable, "-I", wb / "pack-skills.py"], cwd=wb, env=env, check=True)
        skills = folder / "workbuddy-skills"
        skills.mkdir()
        for skill in ("symbia-recall", "symbia-capture", "symbia-contribute"):
            path = wb / (skill + ".zip")
            with ZipFile(path) as archive:
                item = skill + "/SKILL.md"
                if archive.namelist() != [item] or archive.read(item) != (wb / "skills" / item).read_bytes():
                    raise ValueError(f"Invalid skill package: {skill}")
            path.rename(skills / path.name)
        for path in profiles.rglob("*"):
            if path.suffix == ".json":
                json.loads(path.read_bytes())
            elif path.suffix == ".toml":
                tomllib.loads(path.read_text(encoding="utf-8"))
        output = Path(staging) / (name + ".zip")
        with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
            for path in sorted(folder.rglob("*")):
                if path.is_file():
                    archive.write(path, path.relative_to(staging).as_posix())
        with ZipFile(output) as archive:
            if archive.testzip() is not None:
                raise ValueError("Archive verification failed")
        digest = sha256(output.read_bytes()).hexdigest()
        checksum = output.with_suffix(".zip.sha256")
        checksum.write_text(f"{digest}  {output.name}\n", encoding="ascii")
        output.replace(dest / output.name)
        checksum.replace(dest / checksum.name)
        print(digest, dest / output.name)


if __name__ == "__main__":
    package()
