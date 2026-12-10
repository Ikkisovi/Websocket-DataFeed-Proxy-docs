#!/usr/bin/env python3
"""Apply a reviewed, hash-bound docs overlay on the v3 PHX static origin without restarting services."""

import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile


DOC_PAGE_INDEXES = (
    "docs/index.html",
    "docs/market/overview/index.html",
    "docs/market/stocks/index.html",
    "docs/market/options/index.html",
    "docs/market/indices/index.html",
    "docs/market/research-signals/index.html",
    "docs/market/crypto-news/index.html",
    "docs/market/cn/index.html",
    "docs/financial/index.html",
    "docs/financial/regular/index.html",
    "docs/financial/eodhd/index.html",
    "docs/financial/morningstar/index.html",
    "docs/financial/sec/index.html",
    "docs/financial/statements/index.html",
    "docs/financial/ratios-growth/index.html",
    "docs/bulk/download/index.html",
    "docs/realtime/websocket/index.html",
    "docs/realtime/subscriptions/index.html",
    "docs/data-updates/index.html",
    "docs/status/index.html",
    "docs/usage/index.html",
    "docs/universes/index.html",
)

# BEGIN GENERATED ARTICLE FILES
DOC_ARTICLE_INDEXES = (
    "docs/financial/eodhd/eodhd-coverage/index.html",
    "docs/financial/eodhd/eodhd-history/index.html",
    "docs/financial/eodhd/eodhd-overview/index.html",
    "docs/financial/morningstar/morningstar-coverage/index.html",
    "docs/financial/morningstar/morningstar-fields/index.html",
    "docs/financial/morningstar/morningstar-history/index.html",
    "docs/financial/morningstar/morningstar-overview/index.html",
    "docs/financial/morningstar/morningstar-pit/index.html",
    "docs/financial/morningstar/morningstar-processing/index.html",
    "docs/financial/ratios-growth/fmp-balance-sheet-statement-growth/index.html",
    "docs/financial/ratios-growth/fmp-cash-flow-statement-growth/index.html",
    "docs/financial/ratios-growth/fmp-enterprise-values/index.html",
    "docs/financial/ratios-growth/fmp-financial-growth/index.html",
    "docs/financial/ratios-growth/fmp-financial-scores/index.html",
    "docs/financial/ratios-growth/fmp-income-statement-growth/index.html",
    "docs/financial/ratios-growth/fmp-key-metrics-ttm/index.html",
    "docs/financial/ratios-growth/fmp-key-metrics/index.html",
    "docs/financial/ratios-growth/fmp-ratios-ttm/index.html",
    "docs/financial/ratios-growth/fmp-ratios/index.html",
    "docs/financial/regular/fmp-aftermarket-quote/index.html",
    "docs/financial/regular/fmp-aftermarket-trade/index.html",
    "docs/financial/regular/fmp-analyst-estimates/index.html",
    "docs/financial/regular/fmp-available-countries/index.html",
    "docs/financial/regular/fmp-available-exchanges/index.html",
    "docs/financial/regular/fmp-available-industries/index.html",
    "docs/financial/regular/fmp-available-sectors/index.html",
    "docs/financial/regular/fmp-balance-sheet-statement-growth/index.html",
    "docs/financial/regular/fmp-balance-sheet-statement/index.html",
    "docs/financial/regular/fmp-batch-aftermarket-quote/index.html",
    "docs/financial/regular/fmp-batch-aftermarket-trade/index.html",
    "docs/financial/regular/fmp-batch-quote-short/index.html",
    "docs/financial/regular/fmp-batch-quote/index.html",
    "docs/financial/regular/fmp-calendar-support/index.html",
    "docs/financial/regular/fmp-cash-flow-statement-growth/index.html",
    "docs/financial/regular/fmp-cash-flow-statement/index.html",
    "docs/financial/regular/fmp-cik-list/index.html",
    "docs/financial/regular/fmp-company-notes/index.html",
    "docs/financial/regular/fmp-custom-discounted-cash-flow/index.html",
    "docs/financial/regular/fmp-custom-levered-discounted-cash-flow/index.html",
    "docs/financial/regular/fmp-delisted-companies/index.html",
    "docs/financial/regular/fmp-discounted-cash-flow/index.html",
    "docs/financial/regular/fmp-dividends/index.html",
    "docs/financial/regular/fmp-earnings/index.html",
    "docs/financial/regular/fmp-employee-count/index.html",
    "docs/financial/regular/fmp-enterprise-values/index.html",
    "docs/financial/regular/fmp-financial-growth/index.html",
    "docs/financial/regular/fmp-financial-reports-dates/index.html",
    "docs/financial/regular/fmp-financial-scores/index.html",
    "docs/financial/regular/fmp-financial-statement-symbol-list/index.html",
    "docs/financial/regular/fmp-fundamentals-overview/index.html",
    "docs/financial/regular/fmp-future-data-families/index.html",
    "docs/financial/regular/fmp-grades-consensus/index.html",
    "docs/financial/regular/fmp-grades-historical/index.html",
    "docs/financial/regular/fmp-grades/index.html",
    "docs/financial/regular/fmp-historical-employee-count/index.html",
    "docs/financial/regular/fmp-historical-market-capitalization/index.html",
    "docs/financial/regular/fmp-historical-price-eod/index.html",
    "docs/financial/regular/fmp-income-statement-growth/index.html",
    "docs/financial/regular/fmp-income-statement/index.html",
    "docs/financial/regular/fmp-key-executives/index.html",
    "docs/financial/regular/fmp-key-metrics-ttm/index.html",
    "docs/financial/regular/fmp-key-metrics/index.html",
    "docs/financial/regular/fmp-levered-discounted-cash-flow/index.html",
    "docs/financial/regular/fmp-market-capitalization-batch/index.html",
    "docs/financial/regular/fmp-market-capitalization/index.html",
    "docs/financial/regular/fmp-owner-earnings/index.html",
    "docs/financial/regular/fmp-pit-statements/index.html",
    "docs/financial/regular/fmp-price-target-consensus/index.html",
    "docs/financial/regular/fmp-price-target-summary/index.html",
    "docs/financial/regular/fmp-profile/index.html",
    "docs/financial/regular/fmp-quote-short/index.html",
    "docs/financial/regular/fmp-quote/index.html",
    "docs/financial/regular/fmp-ratings-historical/index.html",
    "docs/financial/regular/fmp-ratings-snapshot/index.html",
    "docs/financial/regular/fmp-ratios-ttm/index.html",
    "docs/financial/regular/fmp-ratios/index.html",
    "docs/financial/regular/fmp-request-contract/index.html",
    "docs/financial/regular/fmp-response-metadata/index.html",
    "docs/financial/regular/fmp-revenue-geographic-segmentation/index.html",
    "docs/financial/regular/fmp-revenue-product-segmentation/index.html",
    "docs/financial/regular/fmp-shares-float-all/index.html",
    "docs/financial/regular/fmp-shares-float/index.html",
    "docs/financial/regular/fmp-snapshot-boundary/index.html",
    "docs/financial/regular/fmp-splits/index.html",
    "docs/financial/regular/fmp-stock-list/index.html",
    "docs/financial/regular/fmp-stock-peers/index.html",
    "docs/financial/regular/fmp-stock-price-change/index.html",
    "docs/financial/regular/fmp-symbol-change/index.html",
    "docs/financial/sec/sec-coverage/index.html",
    "docs/financial/sec/sec-history/index.html",
    "docs/financial/sec/sec-overview/index.html",
    "docs/financial/statements/fmp-balance-sheet-statement/index.html",
    "docs/financial/statements/fmp-cash-flow-statement/index.html",
    "docs/financial/statements/fmp-income-statement/index.html",
    "docs/financial/statements/fmp-pit-statements/index.html",
    "docs/market/cn/cn-access/index.html",
    "docs/market/cn/cn-catalog/index.html",
    "docs/market/cn/cn-daily-bars/index.html",
    "docs/market/cn/cn-data-overview/index.html",
    "docs/market/cn/cn-etf-minute/index.html",
    "docs/market/cn/cn-etf/index.html",
    "docs/market/cn/cn-fundamentals/index.html",
    "docs/market/cn/cn-funds/index.html",
    "docs/market/cn/cn-membership/index.html",
    "docs/market/cn/cn-minute-bars/index.html",
    "docs/market/cn/cn-options/index.html",
    "docs/market/cn/cn-reference/index.html",
    "docs/market/cn/cn-shareholders/index.html",
    "docs/market/cn/cn-unavailable/index.html",
    "docs/market/cn/cn-valuation/index.html",
    "docs/market/crypto-news/get-post-v1beta3-crypto-us-snapshots/index.html",
    "docs/market/crypto-news/post-v1-crypto-us-latest-orderbooks/index.html",
    "docs/market/crypto-news/post-v1-history-news/index.html",
    "docs/market/indices/cash-indices-overview/index.html",
    "docs/market/indices/get-post-v1-indices-daily/index.html",
    "docs/market/indices/get-post-v1-indices-history/index.html",
    "docs/market/indices/get-post-v1-indices-minute/index.html",
    "docs/market/indices/get-v1-indices-daily-coverage/index.html",
    "docs/market/indices/get-v1-indices-minute-coverage/index.html",
    "docs/market/options/option-oi-latest/index.html",
    "docs/market/options/post-v1-history-options-bars/index.html",
    "docs/market/options/post-v1-history-options-eod/index.html",
    "docs/market/options/post-v1-history-options-trade-quote/index.html",
    "docs/market/options/post-v1-history-options-trades/index.html",
    "docs/market/options/post-v1-options-contracts/index.html",
    "docs/market/options/post-v1-options-open-interest/index.html",
    "docs/market/options/post-v1-options-snapshots-expiry/index.html",
    "docs/market/options/post-v1-options-snapshots-open-interest/index.html",
    "docs/market/options/post-v1-options-snapshots-quote/index.html",
    "docs/market/options/post-v1-options-snapshots-trade/index.html",
    "docs/market/options/post-v1-options-snapshots/index.html",
    "docs/market/options/post-v3-option-at-time-quote/index.html",
    "docs/market/options/post-v3-option-direct-value/index.html",
    "docs/market/options/post-v3-option-history-greeks-eod/index.html",
    "docs/market/options/post-v3-option-history-greeks/index.html",
    "docs/market/options/post-v3-option-history-implied-volatility/index.html",
    "docs/market/options/post-v3-option-history-ohlc/index.html",
    "docs/market/options/post-v3-option-history-trade/index.html",
    "docs/market/options/post-v3-option-snapshot-greeks/index.html",
    "docs/market/options/post-v3-option-snapshot-implied-volatility/index.html",
    "docs/market/options/post-v3-option-snapshot-ohlc/index.html",
    "docs/market/options/post-v3-option-snapshot-trade/index.html",
    "docs/market/options/provider-fallback-cache/index.html",
    "docs/market/overview/api-contract/index.html",
    "docs/market/overview/authentication/index.html",
    "docs/market/overview/error-codes/index.html",
    "docs/market/overview/free-plan-usage/index.html",
    "docs/market/overview/overview/index.html",
    "docs/market/overview/post-check-status/index.html",
    "docs/market/overview/post-generate-token/index.html",
    "docs/market/overview/post-register/index.html",
    "docs/market/overview/rate-limits/index.html",
    "docs/market/overview/response-delivery/index.html",
    "docs/market/overview/tiers-permissions/index.html",
    "docs/market/research-signals/brain-coverage/index.html",
    "docs/market/research-signals/brain-history/index.html",
    "docs/market/research-signals/brain-latest/index.html",
    "docs/market/research-signals/brain-overview/index.html",
    "docs/market/research-signals/brain-securities/index.html",
    "docs/market/research-signals/brain-universe-snapshot/index.html",
    "docs/market/research-signals/get-post-v1-spectral-tick-flow/index.html",
    "docs/market/research-signals/get-v1-spectral-tick-flow-coverage/index.html",
    "docs/market/research-signals/spectral-fields/index.html",
    "docs/market/research-signals/spectral-methodology/index.html",
    "docs/market/research-signals/spectral-overview/index.html",
    "docs/market/research-signals/spectral-processing/index.html",
    "docs/market/research-signals/spectral-workflows/index.html",
    "docs/market/stocks/market-us-world/index.html",
    "docs/market/stocks/post-v1-history-bars/index.html",
    "docs/market/stocks/post-v1-stock-history-trade-quote/index.html",
    "docs/market/stocks/stock-auctions/index.html",
    "docs/market/stocks/stock-bars/index.html",
    "docs/market/stocks/stock-condition-codes/index.html",
    "docs/market/stocks/stock-data-availability/index.html",
    "docs/market/stocks/stock-exchange-codes/index.html",
    "docs/market/stocks/stock-latest-bars/index.html",
    "docs/market/stocks/stock-latest-quotes/index.html",
    "docs/market/stocks/stock-latest-trades/index.html",
    "docs/market/stocks/stock-quotes/index.html",
    "docs/market/stocks/stock-single-bars/index.html",
    "docs/market/stocks/stock-single-latest-bar/index.html",
    "docs/market/stocks/stock-single-latest-quote/index.html",
    "docs/market/stocks/stock-single-latest-trade/index.html",
    "docs/market/stocks/stock-single-quotes/index.html",
    "docs/market/stocks/stock-single-snapshot/index.html",
    "docs/market/stocks/stock-single-trades/index.html",
    "docs/market/stocks/stock-snapshots/index.html",
    "docs/market/stocks/stock-trades/index.html",
    "docs/realtime/subscriptions/bar/index.html",
    "docs/realtime/subscriptions/quote/index.html",
    "docs/realtime/subscriptions/subscribe/index.html",
    "docs/realtime/subscriptions/trade/index.html",
    "docs/realtime/subscriptions/unsubscribe/index.html",
    "docs/realtime/websocket/auth-message/index.html",
    "docs/realtime/websocket/backpressure/index.html",
    "docs/realtime/websocket/bar/index.html",
    "docs/realtime/websocket/crypto/index.html",
    "docs/realtime/websocket/endpoint/index.html",
    "docs/realtime/websocket/heartbeat/index.html",
    "docs/realtime/websocket/news/index.html",
    "docs/realtime/websocket/options/index.html",
    "docs/realtime/websocket/overnight/index.html",
    "docs/realtime/websocket/quote/index.html",
    "docs/realtime/websocket/reconnect/index.html",
    "docs/realtime/websocket/stocks/index.html",
    "docs/realtime/websocket/subscribe/index.html",
    "docs/realtime/websocket/theta-options/index.html",
    "docs/realtime/websocket/trade/index.html",
    "docs/realtime/websocket/unsubscribe/index.html",
    "docs/universes/universe-overview/index.html",
    "docs/universes/universe-read/index.html",
)
# END GENERATED ARTICLE FILES

RETIRED_DOC_INDEXES = tuple("docs/market/overview/" + name + "/index.html" for name in (
    "post-admin-login", "get-admin-pending", "post-admin-approve", "post-admin-reject",
))

RETIRED_DOC_INDEXES += (
    "docs/financial/morningstar/morningstar-daily-history/index.html",
    "docs/financial/morningstar/morningstar-daily-coverage/index.html",
    "docs/financial/morningstar/morningstar-v3/index.html",
    "docs/financial/eodhd/eodhd-fields/index.html",
)

FILES = (
    "assets/docs-page.js", "assets/token-page.js", "assets/register-page.js",
    "assets/account-page.js", "account-page.jsx", "account.html",
    "assets/checkout-page.js", "checkout-page.jsx", "product-catalog.json",
    "assets/providers/fmp-data.png", "assets/providers/morningstar.png", "assets/providers/alpaca.png",
    "skills/leandata-market-data/SKILL.md",
    "register-page.jsx",
    "docs/public-api-contract.json", "docs/api-contract-source.json",
    "docs/illustrations/brain-ranking-horizontal-v2.png",
    "docs/doc-navigation.mjs", "docs/doc-components.jsx", "docs/doc-layout.css",
    "docs/docs-site.jsx", "docs/data-updates.jsx", "docs/tokens.css", "tokens.css",
    *DOC_PAGE_INDEXES, *DOC_ARTICLE_INDEXES, *RETIRED_DOC_INDEXES, "index.html",
)

RELEASE_ROOT = Path("/srv/leandata-site-public/releases/docs-nav")
PUBLIC_ROOT = Path("/srv/leandata-site-public/public")
CONTAINER = "leandata-phx-s4-direct-20261003-v1-caddy-1"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def atomic_copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=".docs-next-", dir=target.parent)
    os.close(fd)
    try:
        shutil.copyfile(source, name)
        os.chmod(name, 0o644)
        os.replace(name, target)
    finally:
        Path(name).unlink(missing_ok=True)


def safe_file(root, name):
    """Reject symlink parents as well as symlink leaves before any mutation."""
    relative = Path(name)
    assert not relative.is_absolute() and ".." not in relative.parts
    current = root
    assert not current.is_symlink()
    for part in relative.parts:
        current = current / part
        assert not current.is_symlink(), str(current)
    return current


def runtime_identity():
    ids = subprocess.check_output(["docker", "ps", "-aq"], text=True).split()
    if not ids:
        return {}
    records = json.loads(subprocess.check_output(["docker", "inspect", *ids]))
    return {item["Id"]: (item["State"]["StartedAt"], item["State"]["Running"])
            for item in records}


def deploy(release, manifest_path, apply):
    manifest = json.loads(manifest_path.read_text())
    assert re.fullmatch(r"[0-9a-f]{40}", manifest["commit"])
    assert release.name == manifest["commit"]
    assert release.parent == RELEASE_ROOT
    assert set(manifest["files"]) == set(FILES)
    public = PUBLIC_ROOT
    source = release / "proxy-token-site/public"
    container = CONTAINER
    before = json.loads(subprocess.check_output(["docker", "inspect", container]))[0]
    mount = next(m for m in before["Mounts"] if m["Destination"] == "/srv/site-public")
    assert mount["Source"] == str(public) and not mount["RW"]
    identity = (public.stat().st_dev, public.stat().st_ino)
    runtime_before = runtime_identity()
    for name in FILES:
        target = safe_file(public, name)
        safe_file(source, name)
        expected_before = manifest["files"][name]["before"]
        assert not target.is_symlink()
        assert digest(source / name) == manifest["files"][name]["after"], name
        if expected_before is None:
            assert not target.exists(), name
        else:
            assert target.is_file(), name
            assert digest(target) == expected_before, name
    for name, expected in manifest["dependencies"].items():
        assert name in {"token-page.jsx", "language.js", "docs/usage-page.jsx", "docs-site.jsx"}
        assert digest(public / name) == expected, name
    if not apply:
        print("Static docs preflight passed; no live files changed.")
        return

    backup = release / "rollback"
    backup.mkdir()  # Fail closed on an already attempted release.
    for name in FILES:
        live = public / name
        if live.exists():
            target = backup / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(live, target)
    receipt = {**manifest, "container_id": before["Id"], "public_inode": identity,
               "runtime_before": runtime_before, "profile": "leandata-v3-phx-static"}
    try:
        # Keep directory inodes and publish HTML only after the bundles and styles.
        ordered = sorted(FILES, key=lambda name: name.endswith(".html"))
        for name in ordered:
            atomic_copy(source / name, public / name)
        for name in FILES:
            expected = manifest["files"][name]["after"]
            assert digest(public / name) == expected, name
            actual = subprocess.check_output([
                "docker", "exec", container, "sha256sum", "/srv/site-public/" + name,
            ], text=True).split()[0]
            assert actual == expected, name
        after = json.loads(subprocess.check_output(["docker", "inspect", container]))[0]
        assert runtime_before == runtime_identity()
        assert before["Id"] == after["Id"]
        assert before["State"]["StartedAt"] == after["State"]["StartedAt"]
        assert identity == (public.stat().st_dev, public.stat().st_ino)
        receipt["status"] = "host_container_verified_public_acceptance_pending"
    except BaseException:
        for name in FILES:
            saved = backup / name
            live = public / name
            if saved.exists():
                atomic_copy(saved, live)
            else:
                live.unlink(missing_ok=True)
        receipt["status"] = "rolled_back"
        raise
    finally:
        (release / "deployment.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps({"commit": manifest["commit"], "status": receipt["status"]}))


def rollback(release, manifest_path):
    """Restore the original bytes only while the applied release still owns them."""
    manifest = json.loads(manifest_path.read_text())
    receipt_path = release / "deployment.json"
    receipt = json.loads(receipt_path.read_text())
    assert re.fullmatch(r"[0-9a-f]{40}", manifest["commit"])
    assert release.name == manifest["commit"] and release.parent == RELEASE_ROOT
    assert set(manifest["files"]) == set(FILES)
    assert receipt["commit"] == manifest["commit"]
    assert receipt["status"] == "host_container_verified_public_acceptance_pending"
    before = json.loads(subprocess.check_output(["docker", "inspect", CONTAINER]))[0]
    assert before["Id"] == receipt["container_id"]
    assert list((PUBLIC_ROOT.stat().st_dev, PUBLIC_ROOT.stat().st_ino)) == receipt["public_inode"]
    backup = release / "rollback"
    for name in FILES:
        live, saved = safe_file(PUBLIC_ROOT, name), safe_file(backup, name)
        assert not live.is_symlink() and digest(live) == manifest["files"][name]["after"], name
        expected = manifest["files"][name]["before"]
        if expected is None:
            assert not saved.exists(), name
        else:
            assert saved.is_file() and digest(saved) == expected, name
    for name in FILES:
        live, saved = PUBLIC_ROOT / name, backup / name
        if saved.exists():
            atomic_copy(saved, live)
        else:
            live.unlink()
    for name in FILES:
        expected = manifest["files"][name]["before"]
        live = PUBLIC_ROOT / name
        assert (not live.exists()) if expected is None else digest(live) == expected, name
    after = json.loads(subprocess.check_output(["docker", "inspect", CONTAINER]))[0]
    assert before["Id"] == after["Id"] and before["State"]["StartedAt"] == after["State"]["StartedAt"]
    receipt["status"] = "rolled_back_by_operator"
    receipt_path.write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps({"commit": manifest["commit"], "status": receipt["status"]}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument("manifest", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--apply", action="store_true")
    mode.add_argument("--rollback", action="store_true")
    args = parser.parse_args()
    with open("/srv/leandata-site-public/docs-static-deploy.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.rollback:
            rollback(args.release.resolve(), args.manifest.resolve())
        else:
            deploy(args.release.resolve(), args.manifest.resolve(), args.apply)
