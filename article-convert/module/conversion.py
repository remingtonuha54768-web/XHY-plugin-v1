#!/usr/bin/env python3
"""Convert a WeChat article JSON array to article-cli input, entirely offline."""
import argparse
import hashlib
import json
import re
from datetime import datetime
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit


def numeric_id(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+", value):
        raise ValueError("Target and category IDs must be decimal strings")
    return value


def source_identity(record):
    url = str(record.get("url") or "").strip()
    parts = urlsplit(url)
    if parts.scheme not in ("https", "http") or parts.hostname != "mp.weixin.qq.com" or parts.username or parts.password:
        raise ValueError("Each record needs its original mp.weixin.qq.com article URL")
    query = parse_qs(parts.query)
    if parts.path.rstrip("/") == "/s":
        if not all(len(query.get(k, [])) == 1 and query[k][0] for k in ("__biz", "mid", "idx")):
            raise ValueError("Long WeChat URLs require __biz, mid and idx for stable identity")
        canonical_query = urlencode([(k, query[k][0]) for k in ("__biz", "mid", "idx")])
    elif parts.path.startswith("/s/") and parts.path.removeprefix("/s/").strip("/"):
        canonical_query = ""
    else:
        raise ValueError("Unsupported WeChat article URL")
    canonical = urlunsplit(("https", "mp.weixin.qq.com", parts.path.rstrip("/"), canonical_query, ""))
    return {"namespace": "mp.weixin.qq.com", "id": hashlib.sha256(canonical.encode()).hexdigest(), "url": url}


def convert(records, sh_id, category_ids, identity=None, publication="draft", partial=False):
    if not isinstance(records, list) or not records:
        raise ValueError("Input must be a non-empty article JSON array")
    if publication not in ("draft", "published"):
        raise ValueError("publication must be draft or published")
    categories = list(dict.fromkeys(numeric_id(v) for v in category_ids))
    if not categories:
        raise ValueError("At least one verified category record ID is required")
    identity = {key: numeric_id(value) for key, value in (identity or {}).items()}
    result = {"schemaVersion": 1, "target": {"shId": numeric_id(sh_id)}, "identity": identity,
              "publication": publication, "articles": []}
    bodies, seen = {}, set()
    for record in records:
        if not isinstance(record, dict):
            raise ValueError("Every article must be an object")
        source = source_identity(record)
        if source["id"] in seen:
            raise ValueError("Duplicate WeChat source identity")
        seen.add(source["id"])
        title, content = record.get("title"), record.get("content")
        if not isinstance(title, str) or not title.strip() or not isinstance(content, str) or not content.strip():
            raise ValueError("Every article requires a non-empty title and content")
        timestamp = str(record.get("publishTime") or record.get("publish_date") or record.get("publish_time") or "").strip()
        date_only = bool(re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", timestamp))
        if date_only:
            timestamp += " 00:00:00"
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}", timestamp):
            raise ValueError("Missing or invalid publication time; never use the execution date")
        datetime.strptime(timestamp, "%Y-%m-%d %H:%M:%S")
        filename = "html/" + source["id"] + ".html"
        bodies[filename] = content
        article = {"source": source, "kind": "body", "categoryIds": categories[:], "title": title.strip(),
                   "publishTime": timestamp, "htmlFile": filename,
                   "provenance": {"format": "wechat-article-array", "timeDefaulted": date_only,
                                  "acceptedPartialCrawl": partial, "upstreamOldHtmlId": record.get("oldHtmlId") or record.get("id")}}
        if record.get("thumbImg"):
            article["cover"] = {"url": str(record["thumbImg"])}
        result["articles"].append(article)
    return result, bodies


def export(source, out_dir, sh_id, category_ids, identity=None, publication="draft", accept_partial=False):
    source, out_dir = Path(source).resolve(), Path(out_dir).resolve()
    errors = source.with_name(source.stem + ".errors.json")
    failures = json.loads(errors.read_text(encoding="utf-8-sig")) if errors.exists() else []
    if failures and not accept_partial:
        raise ValueError("Crawl errors remain; inspect them before explicitly using --accept-partial")
    value, bodies = convert(json.loads(source.read_text(encoding="utf-8-sig")), sh_id, category_ids,
                            identity, publication, bool(failures))
    # Refuse to overwrite an existing frozen export, even an empty directory.
    out_dir.mkdir(parents=True, exist_ok=False)
    (out_dir / "html").mkdir()
    for name, content in bodies.items():
        (out_dir / name).write_text(content, encoding="utf-8", newline="\n")
    target = out_dir / "articles.json"
    target.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return {"input": str(target), "count": len(bodies), "publication": publication,
            "acceptedPartialCrawl": bool(failures), "onlineVerified": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--out-dir", required=True, help="New directory for articles.json and HTML")
    parser.add_argument("--sh-id", required=True)
    parser.add_argument("--category-id", action="append", required=True)
    parser.add_argument("--branch-id")
    parser.add_argument("--admin-id")
    parser.add_argument("--publication", choices=["draft", "published"], default="draft")
    parser.add_argument("--accept-partial", action="store_true")
    args = parser.parse_args()
    identity = {k: v for k, v in {"branchId": args.branch_id, "adminId": args.admin_id}.items() if v is not None}
    try:
        print(json.dumps(export(args.input, args.out_dir, args.sh_id, args.category_id, identity,
                                args.publication, args.accept_partial), ensure_ascii=False))
    except (ValueError, OSError) as exc:
        parser.exit(1, str(exc) + "\n")


if __name__ == "__main__":
    main()
