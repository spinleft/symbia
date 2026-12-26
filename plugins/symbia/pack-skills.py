"""Pack each WorkBuddy skill separately without including local configuration."""
from pathlib import Path
from zipfile import ZipFile

root = Path(__file__).resolve().parent
for name in ("symbia-recall", "symbia-capture", "symbia-contribute"):
    path = root / "skills" / name / "SKILL.md"
    if not path.is_file() or path.resolve() != path:
        raise SystemExit(f"Expected a regular skill file at {path}")
    with ZipFile(root / f"{name}.zip", "x") as archive:
        archive.write(path, f"{name}/SKILL.md")
    print(f"{name}.zip")
