"""Build reproducible packages for the ResearchOS plugins matching a release tag."""
import argparse
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1] / "plugins"
COMMON = ("manifest.json", "README.md", "main.js", "renderer.js")
EXTRA = {
    "asset-repo": ("assets/styles.css", "skills/asset-repo-weekly.md"),
    "reader-plus": ("style.css",),
    "research-graph": ("style.css", "canvas.js", "graph.js"),
    "research-radar": (
        "style.css", "profile.mjs", "guide.mjs", "openalex.mjs", "channels.mjs",
        "crossref.mjs", "citations.mjs", "feeds.mjs", "pool.mjs", "rank.js",
    ),
}


def build(tag, output):
    if not re.fullmatch(r"v\d+\.\d+\.\d+", tag):
        raise ValueError("Expected a version tag such as v1.0.0")
    output.mkdir(parents=True, exist_ok=True)
    checksums = []
    for name, extra in EXTRA.items():
        folder = ROOT / name
        manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        plugin_id = f"org.researchos.{name}"
        if manifest["id"] != plugin_id:
            raise ValueError(f"Unexpected plugin ID in {name}")
        if manifest["version"] != tag[1:]:
            continue
        if manifest["main"] != "main.js" or manifest["renderer"] != "renderer.js":
            raise ValueError(f"Unexpected entry points in {name}")
        target = output / f"{plugin_id}-{tag[1:]}.zip"
        with ZipFile(target, "w", compression=ZIP_STORED) as archive:
            for filename in COMMON + extra:
                path = folder / filename
                if path.resolve() != path or not path.is_file():
                    raise ValueError(f"Invalid plugin file {path}")
                entry = ZipInfo(filename, date_time=(2000, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, path.read_bytes())
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        checksums.append(f"{digest}  {target.name}")
    if not checksums:
        raise ValueError(f"No plugin matches {tag}")
    (output / "SHA256SUMS.txt").write_bytes(("\n".join(checksums) + "\n").encode("ascii"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("--output", type=Path, default=ROOT.parent / "dist")
    args = parser.parse_args()
    build(args.tag, args.output)
