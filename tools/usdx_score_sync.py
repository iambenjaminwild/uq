#!/usr/bin/env python3
"""Sync new USDX score rows from Ultrastar.db to the UltraQueue NAS API.

Runs on the Mac via launchd. Tracks a rowid cursor so each run only
ships rows USDX has written since the last sync.
"""
import json
import os
import sqlite3
import sys
import urllib.request

NAS = os.environ.get("UQ_URL", "http://192.168.50.251:8484")
DB = os.path.expanduser(
    os.environ.get(
        "USDX_DB",
        "~/Library/Application Support/UltraStar Deluxe/Ultrastar.db",
    )
)
CURSOR = os.path.expanduser("~/.ultraqueue-score-cursor")


def cursor_key():
    return DB


def main():
    if not os.path.exists(DB):
        return
    last = 0
    try:
        data = json.loads(open(CURSOR).read())
        last = int(data.get(cursor_key(), 0))
    except Exception:
        pass

    con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
    try:
        rows = con.execute(
            """SELECT s.rowid, s.Player, s.Score, s.Date,
                      COALESCE(so.Artist,''), COALESCE(so.Title,'')
               FROM us_scores s
               LEFT JOIN us_songs so ON so.ID = s.SongID
               WHERE s.rowid > ? ORDER BY s.rowid""",
            (last,),
        ).fetchall()
    finally:
        con.close()
    if not rows:
        return

    events = [
        {
            "player": r[1] or "Player",
            "score": int(r[2] or 0),
            "date": int(r[3] or 0),
            "artist": r[4],
            "title": r[5],
        }
        for r in rows
    ]
    req = urllib.request.Request(
        f"{NAS}/api/usdx/scores",
        data=json.dumps({"events": events}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(req, timeout=8).read()
    except Exception as e:
        print(f"sync failed: {e}", file=sys.stderr)
        return

    try:
        cur = {}
        if os.path.exists(CURSOR):
            cur = json.loads(open(CURSOR).read())
        cur[cursor_key()] = rows[-1][0]
        open(CURSOR, "w").write(json.dumps(cur))
    except Exception:
        pass
    print(f"synced {len(events)} score(s)")


if __name__ == "__main__":
    main()
