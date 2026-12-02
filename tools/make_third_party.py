"""Write THIRD_PARTY.md: every library the lineage graph bundles (dagre, React Flow and what they pull in), its version,
licence and licence text, read from web/node_modules. Run it after changing those libraries.

    python tools/make_third_party.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NM = ROOT / "web" / "node_modules"
TOP = ["@dagrejs/dagre", "@xyflow/react"]  # React and React DOM, also MIT, were here before


def tree() -> list[dict]:
    seen, todo, out = set(), list(TOP), []
    while todo:
        name = todo.pop()
        if name in seen or name.startswith("@types/"):
            continue
        seen.add(name)
        home = NM.joinpath(*name.split("/"))
        if not (home / "package.json").exists():
            continue
        meta = json.loads((home / "package.json").read_text(encoding="utf-8"))
        text = next((f.read_text(encoding="utf-8", errors="replace").strip() for f in sorted(home.iterdir())
                     if f.is_file() and f.name.upper().startswith(("LICENSE", "LICENCE"))), "")
        out.append({"name": name, "version": meta.get("version"), "license": meta.get("license"), "text": text})
        todo += [d for d in meta.get("dependencies") or {} if d not in ("react", "react-dom")]
    return sorted(out, key=lambda x: x["name"])


def main() -> None:
    libs = tree()
    lines = ["# Third-party libraries", "",
             "The lineage diagram draws with the libraries below, bundled into `app/web/dist`. Each allows commercial use",
             "and redistribution; each asks that its copyright notice and licence travel with it, which this file does.", "",
             "| Library | Version | Licence |", "|---|---|---|"]
    lines += [f"| {x['name']} | {x['version']} | {x['license']} |" for x in libs]
    for x in libs:
        lines += ["", f"## {x['name']} {x['version']} ({x['license']})", "", "```", x["text"] or "(no licence file shipped)", "```"]
    (ROOT / "THIRD_PARTY.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote THIRD_PARTY.md: {len(libs)} libraries")


if __name__ == "__main__":
    main()
