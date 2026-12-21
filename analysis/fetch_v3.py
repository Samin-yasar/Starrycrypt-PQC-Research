#!/usr/bin/env python3
"""
StarryCrypt-PQC Fetch Telemetry v3 Data
Fetches all benchmark records from benchmark_sessions_v3 and exports them to a CSV.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

SUPABASE_URL = "https://YOUR_PROJECT_REF.supabase.co"
ANON_KEY = "YOUR_SUPABASE_ANON_KEY"


def fetch_all_records(since: str | None = None, timeout: int = 30) -> list[dict]:
    headers = {
        "apikey": ANON_KEY,
        "Authorization": f"Bearer {ANON_KEY}",
        "Content-Type": "application/json",
    }

    all_records: list[dict] = []
    limit = 1000
    offset = 0

    print("Fetching records from Supabase...", flush=True)
    while True:
        params: dict[str, str | int] = {
            "select": "*",
            "order": "created_at.asc",
            "limit": limit,
            "offset": offset,
        }
        if since:
            params["created_at"] = f"gte.{since}"
        url = f"{SUPABASE_URL}/rest/v1/benchmark_sessions_v3?{urllib.parse.urlencode(params)}"
        req = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as response:
                data = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="replace")
            print(f"HTTP error {e.code} fetching data: {body or e.reason}", file=sys.stderr)
            sys.exit(1)
        except urllib.error.URLError as e:
            print(f"Network error fetching data: {e.reason}", file=sys.stderr)
            sys.exit(1)
        except (json.JSONDecodeError, UnicodeDecodeError) as e:
            print(f"Invalid JSON response from Supabase: {e}", file=sys.stderr)
            sys.exit(1)

        if not isinstance(data, list):
            print(f"Unexpected response payload type: {type(data).__name__}", file=sys.stderr)
            sys.exit(1)
        if not data:
            break

        all_records.extend(data)
        print(f"  Fetched {len(all_records)} records so far...", flush=True)
        if len(data) < limit:
            break
        offset += limit

    return all_records


def main() -> None:
    parser = argparse.ArgumentParser(description="Fetch benchmark_sessions_v3 rows to CSV.")
    parser.add_argument("--since", help="Only fetch rows with created_at >= TIMESTAMP (ISO-8601 UTC).")
    parser.add_argument("--output", help="Override output CSV path.")
    parser.add_argument("--timeout", type=int, default=30, help="HTTP request timeout in seconds.")
    args = parser.parse_args()

    records = fetch_all_records(since=args.since, timeout=args.timeout)
    if not records:
        print("ERROR: No records found in benchmark_sessions_v3 matching the query.", file=sys.stderr)
        sys.exit(1)

    if args.output:
        out_filename = args.output
        out_dir = os.path.dirname(out_filename)
        if out_dir:
            os.makedirs(out_dir, exist_ok=True)
    else:
        out_dir = "performance_data"
        os.makedirs(out_dir, exist_ok=True)
        date_str = datetime.now().strftime("%Y-%m-%d")
        suffix = "-clean" if args.since else ""
        out_filename = os.path.join(out_dir, f"starrycrypt_telemetry_v3_{date_str}{suffix}.csv")

    # Union of keys across all records so late-added columns are never silently dropped
    fieldnames = list(dict.fromkeys(k for row in records for k in row.keys()))

    print(f"Writing {len(records)} records ({len(fieldnames)} columns) to {out_filename}...", flush=True)
    try:
        with open(out_filename, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
            writer.writeheader()
            for row in records:
                formatted_row = {
                    k: json.dumps(v) if isinstance(v, (dict, list)) else v
                    for k, v in row.items()
                }
                writer.writerow(formatted_row)
        print("Done!", flush=True)
    except OSError as e:
        print(f"Error writing CSV file: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
