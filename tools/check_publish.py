#!/usr/bin/env python3
"""Check the Git index (or a committed tree), never the ignored local archive."""

import argparse
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "publication-manifest.json"
PRIVATE_PARTS = {".git", ".local", "bank", "sessions", "resources", "papers", "paper",
                 "附件", "原图", "题目整理", "chengxiaoyu", "diagnostics", "tmp"}
TEXT_SUFFIXES = {".md", ".py", ".json", ".html", ".css", ".js", ".mjs", ".yml", ".yaml", ".txt"}
PATTERNS = {
    "private key": re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----"),
    "access token": re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,}|sk-[A-Za-z0-9_-]{20,})\b"),
    "credential assignment": re.compile(r'''(?i)(?:api[_-]?key|access[_-]?token|password|secret)\s*[=:]\s*["']([A-Za-z0-9_+/=-]{20,})["']'''),
    "personal filesystem path": re.compile(r"/(?:Users|home|root)/[A-Za-z0-9_.-]+"),
    "personal email": re.compile(r"[A-Za-z0-9._%+-]+@(?:qq|163|126|gmail|outlook)\.com\b", re.I),
}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def entries(tree):
    if tree:
        records = git("ls-tree", "-r", "-z", tree)
    else:
        records = git("ls-files", "--stage", "-z")
    result = {}
    for record in records.split(b"\0"):
        if not record:
            continue
        metadata, path = record.split(b"\t", 1)
        mode, second, third = metadata.decode().split()
        if not tree and third != "0":
            raise ValueError("Unmerged index entry")
        result[path.decode()] = (mode, third if tree else second)
    return result


def read_blob(oid):
    return git("cat-file", "blob", oid)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tree", help="Check a committed Git tree, e.g. HEAD; default: staged index")
    args = parser.parse_args()
    tracked = entries(args.tree)
    if MANIFEST not in tracked:
        sys.exit("FAIL: stage the publication manifest first")
    manifest = json.loads(read_blob(tracked[MANIFEST][1]))
    allowed = manifest["files"]
    if not isinstance(allowed, list) or len(set(allowed)) != len(allowed):
        sys.exit("FAIL: manifest must contain unique file paths")
    errors = [f"unreviewed file: {p}" for p in sorted(tracked.keys() - set(allowed))]
    errors += [f"manifest file missing from Git: {p}" for p in sorted(set(allowed) - tracked.keys())]
    total = 0
    for path, (mode, oid) in tracked.items():
        parts = PurePosixPath(path).parts
        if mode not in {"100644", "100755"}:
            errors.append(f"symlink, nested repository or unsupported mode: {path}")
            continue
        if set(parts) & PRIVATE_PARTS or any(p.startswith('.env') for p in parts):
            errors.append(f"local-only path: {path}")
        data = read_blob(oid)
        total += len(data)
        if len(data) > 2 * 1024 * 1024:
            errors.append(f"oversized file: {path}")
        if data.startswith((b"%PDF-", b"PK\x03\x04", b"\x89PNG", b"\xff\xd8\xff")):
            errors.append(f"paper, image or archive signature: {path}")
        is_font = (path.startswith("kaoyan-exam/public/vendor/katex/dist/fonts/")
                   and PurePosixPath(path).suffix in {".ttf", ".woff", ".woff2"})
        if is_font:
            continue
        if PurePosixPath(path).suffix not in TEXT_SUFFIXES and path not in {".gitignore"} and PurePosixPath(path).name != "LICENSE":
            errors.append(f"unapproved file type: {path}")
        try:
            content = data.decode("utf-8")
        except UnicodeDecodeError:
            errors.append(f"unexpected binary file: {path}")
            continue
        for label, pattern in PATTERNS.items():
            if pattern.search(content):
                # Report the category and filename without printing sensitive values.
                errors.append(f"{label}: {path}")
    if errors:
        print("Publication check failed:")
        print("\n".join(f"- {error}" for error in errors))
        return 1
    print(f"Publication check passed: {len(tracked)} reviewed files, {total / 1024 / 1024:.2f} MiB; no blocked material detected.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
