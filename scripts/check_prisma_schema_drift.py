#!/usr/bin/env python3
"""Reject Prisma schema drift while allowing known unmodelled pg_trgm indexes."""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys


ALLOWED_UNMODELLED_INDEX_DROPS = (
    "EnterpriseArchive_normalizedName_trgm",
    "EnterpriseArchive_legalRepresentative_trgm",
    "EnterpriseFormerName_normalizedName_trgm",
)


def main() -> int:
    shadow_url = os.environ.get("SHADOW_DATABASE_URL", "").strip()
    if not shadow_url:
        print("SHADOW_DATABASE_URL is required", file=sys.stderr)
        return 1

    npx = shutil.which("npx.cmd") or shutil.which("npx")
    if not npx:
        print("npx was not found on PATH", file=sys.stderr)
        return 1

    command = [
        npx,
        "prisma",
        "migrate",
        "diff",
        "--from-migrations",
        "prisma/migrations",
        "--to-schema-datamodel",
        "prisma/schema.prisma",
        "--shadow-database-url",
        shadow_url,
        "--script",
    ]
    result = subprocess.run(command, text=True, capture_output=True, check=False)
    if result.returncode != 0:
        print(result.stdout, end="", file=sys.stderr)
        print(result.stderr, end="", file=sys.stderr)
        return result.returncode

    remaining = result.stdout
    for index_name in ALLOWED_UNMODELLED_INDEX_DROPS:
        pattern = re.compile(
            rf'--\s*DropIndex\s*\n'
            rf'DROP\s+INDEX(?:\s+IF\s+EXISTS)?\s+'
            rf'(?:(?:"?public"?)\s*\.\s*)?"?{re.escape(index_name)}"?\s*;\s*\n?',
            re.IGNORECASE,
        )
        remaining = pattern.sub("", remaining)

    remaining = "\n".join(
        line.rstrip() for line in remaining.splitlines()
    ).strip()
    if remaining:
        print(
            "Unexpected Prisma schema drift remains after allowing known "
            "pg_trgm indexes:\n",
            file=sys.stderr,
        )
        print(remaining, file=sys.stderr)
        return 1

    print("No unexpected Prisma schema drift.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
