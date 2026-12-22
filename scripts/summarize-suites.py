#!/usr/bin/env python3
"""Condense mocha JSON reports of Mongoose's own test suite into one comparable file.

Usage: summarize-suites.py <results dir with <label>/{env.txt,report.json}> <out.json>
Each label is one install of mongoose@8.24.15 with a different mongodb/bson pair.
"""
import json
import sys
from collections import Counter
from pathlib import Path

TOTAL_DEFINED = None  # taken from the stock run, where every suite executes


def load(label_dir: Path) -> dict:
    env = dict(
        line.split("=", 1) for line in (label_dir / "env.txt").read_text().split() if "=" in line
    )
    report = json.loads((label_dir / "report.json").read_text())
    stats = report["stats"]
    failures = report["failures"]
    reasons = Counter((f["err"].get("message") or "").split("\n")[0][:120] for f in failures)
    return {
        "label": label_dir.name,
        "mongodb": env.get("mongodb"),
        "bson_for_mongoose": env.get("bson(root)"),
        "replica_set": label_dir.name.startswith("rs-"),
        "tests_executed": stats["tests"],
        "passes": stats["passes"],
        "failures": stats["failures"],
        "pending": stats["pending"],
        "hook_failures": sum(1 for f in failures if '"before' in f["fullTitle"] or '"after' in f["fullTitle"]),
        "duration_s": round(stats["duration"] / 1000, 1),
        "top_failure_reasons": reasons.most_common(5),
        "failed_tests": sorted(f["fullTitle"] for f in failures)[:50],
    }


def main() -> None:
    root, out = Path(sys.argv[1]), Path(sys.argv[2])
    runs = [load(d) for d in sorted(root.iterdir()) if (d / "report.json").exists()]
    out.write_text(json.dumps({"mongoose": "8.24.15", "mongod": "8.3.16", "runs": runs}, indent=2) + "\n")
    for r in runs:
        print(f"{r['label']:<16} mongodb {r['mongodb']:<7} bson {r['bson_for_mongoose']:<7} "
              f"executed {r['tests_executed']:>5} pass {r['passes']:>5} fail {r['failures']:>4} pending {r['pending']:>3} hooks {r['hook_failures']}")


if __name__ == "__main__":
    main()
