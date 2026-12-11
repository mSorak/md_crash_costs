"""Fill data_cache/ with a data release from the Perfect Numbers hub (Cloudflare R2), or with the fixture.

    python scripts/get_data.py                      # latest release that passed the hub's gates
    python scripts/get_data.py --release 2026-11.1  # a specific release (rollback, or the one a piece cites)
    python scripts/get_data.py --fixture            # synthetic data, no credentials needed

Releases live at  exports/crash-cost-md/<release_id>/  in the bucket and are never changed once written.
The hub writes the id of the newest good release to  pointers/crash-cost-md/latest.json.
Credentials come from the environment (read-only R2 token): R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY,
R2_ENDPOINT, optional R2_BUCKET (default pn-data). Nothing here prints them.
Run from crash_cost_app/.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parent.parent
CACHE = APP_ROOT / "data_cache"
PREFIX = "exports/crash-cost-md"
POINTER = "pointers/crash-cost-md/latest.json"
REQUIRED = ["crashes.parquet", "meta.json", "geo/county.geojson", "geo/place.geojson", "geo/tract.geojson"]


def _client():
    import boto3

    return boto3.client("s3", endpoint_url=os.environ["R2_ENDPOINT"], region_name="auto",
                        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"])


def _clear() -> None:
    for p in CACHE.iterdir() if CACHE.exists() else []:
        if p.name == "README.md":
            continue
        shutil.rmtree(p) if p.is_dir() else p.unlink()
    CACHE.mkdir(exist_ok=True)


def fetch_release(release: str | None) -> str:
    s3, bucket = _client(), os.environ.get("R2_BUCKET", "pn-data")
    if not release:
        release = json.loads(s3.get_object(Bucket=bucket, Key=POINTER)["Body"].read())["release_id"]
    prefix = f"{PREFIX}/{release}/"
    keys = [o["Key"] for page in s3.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix)
            for o in page.get("Contents", []) if not o["Key"].endswith("/")]
    missing = [f for f in REQUIRED if prefix + f not in keys]
    if missing:
        sys.exit(f"release {release} is missing {missing}")
    _clear()
    for key in keys:
        dest = CACHE / key[len(prefix):]
        dest.parent.mkdir(parents=True, exist_ok=True)
        s3.download_file(bucket, key, str(dest))
    return release


def make_fixture() -> str:
    _clear()
    subprocess.run([sys.executable, str(APP_ROOT / "backend/tests/fixture/make_fixture.py"), "--out", str(CACHE)],
                   check=True)
    return "fixture"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--release", help="release id, e.g. 2026-11.1 (default: latest)")
    ap.add_argument("--fixture", action="store_true", help="write synthetic data instead")
    ap.add_argument("--fallback-fixture", action="store_true",
                    help="use the fixture if the bucket has no release yet (staging before the first release)")
    a = ap.parse_args()
    if a.fixture:
        got = make_fixture()
    else:
        try:
            got = fetch_release(a.release)
        except Exception as e:  # noqa: BLE001
            if not a.fallback_fixture or a.release:
                raise
            print(f"no release available ({type(e).__name__}); using the fixture", file=sys.stderr)
            got = make_fixture()
    meta = json.loads((CACHE / "meta.json").read_text())
    print(f"data_cache: {got} · data through {meta.get('data_through') or meta.get('max_crash_date')} · "
          f"{meta.get('n_crashes', '?'):,} crashes")


if __name__ == "__main__":
    main()
