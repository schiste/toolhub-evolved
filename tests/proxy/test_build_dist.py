# SPDX-License-Identifier: GPL-3.0-or-later
"""Tests for the production static build helper."""

import json
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from tools import build_dist, bundle_modules  # noqa: E402


def test_asset_version_uses_git_rev_for_clean_static_tree(monkeypatch):
    def fake_run(args, **_kwargs):
        if args[:3] == ["git", "rev-parse", "--short=12"]:
            return SimpleNamespace(stdout="abc123\n")
        if args[:3] == ["git", "status", "--porcelain"]:
            return SimpleNamespace(stdout="")
        raise AssertionError(f"unexpected command: {args}")

    monkeypatch.setenv("TOOLHUB_ASSET_VERSION", "")
    monkeypatch.setattr(build_dist.subprocess, "run", fake_run)

    assert build_dist._asset_version() == "abc123"


def test_asset_version_changes_for_uncommitted_static_tree(monkeypatch, tmp_path):
    src = tmp_path / "public_html"
    src.mkdir()
    (src / "main.js").write_text("export const ok = true;\n", encoding="utf-8")

    def fake_run(args, **_kwargs):
        if args[:3] == ["git", "rev-parse", "--short=12"]:
            return SimpleNamespace(stdout="abc123\n")
        if args[:3] == ["git", "status", "--porcelain"]:
            return SimpleNamespace(stdout=" M public_html/main.js\n")
        raise AssertionError(f"unexpected command: {args}")

    monkeypatch.delenv("TOOLHUB_ASSET_VERSION", raising=False)
    monkeypatch.setattr(build_dist, "SRC", src)
    monkeypatch.setattr(build_dist.subprocess, "run", fake_run)

    assert build_dist._asset_version().startswith("abc123-")


def _fixture_app(tmp_path):
    """A miniature of the real app: shell, landing route, lazy route, worker."""
    src = tmp_path / "public_html"
    (src / "styles").mkdir(parents=True)
    (src / "lib" / "core").mkdir(parents=True)
    (src / "lib" / "workers").mkdir(parents=True)
    (src / "views").mkdir(parents=True)
    (src / "data").mkdir(parents=True)
    (src / "index.html").write_text(
        """<!doctype html>
<link rel="stylesheet" href="/styles/base.css">
<link rel="modulepreload" href="/main.js">
<link rel="modulepreload" href="/stale.js">
<script type="module" src="/main.js"></script>
""",
        encoding="utf-8",
    )
    (src / "main.js").write_text(
        'import { $ } from "./lib/core/dom.js";\n'
        'import { viewHome } from "./views/home.js";\n'
        'export const boot = () => import("./views/graph.js").then((m) => m.viewGraph($, viewHome));\n',
        encoding="utf-8",
    )
    (src / "styles" / "base.css").write_text("body { color: black; }\n", encoding="utf-8")
    (src / "lib" / "core" / "dom.js").write_text("export const $ = () => null;\n", encoding="utf-8")
    (src / "lib" / "core" / "layout.js").write_text("export const settle = () => 1;\n", encoding="utf-8")
    (src / "lib" / "workers" / "graph-layout-worker.js").write_text(
        'import { settle } from "../core/layout.js";\nself.onmessage = () => settle();\n', encoding="utf-8"
    )
    (src / "views" / "home.js").write_text(
        'import { $ } from "../lib/core/dom.js";\nexport const viewHome = () => $();\n', encoding="utf-8"
    )
    (src / "views" / "graph.js").write_text(
        'export function viewGraph() {\n\treturn new URL("../lib/workers/graph-layout-worker.js", import.meta.url);\n}\n',
        encoding="utf-8",
    )
    (src / "data" / "changelog.json").write_text('{"retired": true}\n', encoding="utf-8")
    (src / "data" / "deployments.json").write_text('{"stale": true}\n', encoding="utf-8")
    return src


def _use_fixture(monkeypatch, tmp_path, src):
    monkeypatch.setattr(build_dist, "SRC", src)
    monkeypatch.setattr(build_dist, "DIST", tmp_path / "dist")
    monkeypatch.setattr(build_dist, "TMP", tmp_path / "dist.tmp")
    monkeypatch.setattr(build_dist, "_asset_version", lambda: "abc123")
    monkeypatch.setattr(build_dist, "_minify_js", lambda text: text)
    monkeypatch.setattr(build_dist, "_minify_css", lambda text: text)
    return tmp_path / "dist"


def test_build_versions_html_assets_and_stages_data(monkeypatch, tmp_path):
    src = _fixture_app(tmp_path)
    dist = _use_fixture(monkeypatch, tmp_path, src)
    staged_manifest = tmp_path / "staged-deployments.json"
    staged_manifest.write_text('{"deployments": [{"id": "current"}]}\n', encoding="utf-8")

    build_dist.build(staged_manifest)

    html = (dist / "index.html").read_text(encoding="utf-8")
    assert 'href="/styles/base.css?v=abc123"' in html
    assert not (dist / "data" / "changelog.json").exists()
    assert (
        json.loads((dist / "data" / "deployments.json").read_text(encoding="utf-8"))["deployments"][0]["id"]
        == "current"
    )


def test_lazy_type_reference_does_not_create_runtime_exports(monkeypatch, tmp_path):
    src = _fixture_app(tmp_path)
    dist = _use_fixture(monkeypatch, tmp_path, src)
    route = src / "views" / "graph.js"
    route.write_text('/** @import { Fields } from "../lib/core/dom.js" */\n' + route.read_text(encoding="utf-8"), encoding="utf-8")
    build_dist.build()
    for chunk in (dist / "bundle").glob("*.js"):
        assert not re.search(r"^(?:import|export) \{[^}]*\bFields\b", chunk.read_text(encoding="utf-8"), re.M)


def test_build_points_the_page_at_one_bundle(monkeypatch, tmp_path):
    """The whole first-paint graph arrives as a single response.

    39 modules were being fetched for a cold landing page, completing at
    roughly three per 100ms — 1.8s to deliver 122 KB. The pod served each one
    in single-digit milliseconds, so the cost was a fixed per-request overhead
    further out. The bytes were never the problem; the request count was.
    """
    src = _fixture_app(tmp_path)
    dist = _use_fixture(monkeypatch, tmp_path, src)

    build_dist.build()
    html = (dist / "index.html").read_text(encoding="utf-8")

    assert 'src="/bundle/app.js?v=abc123"' in html
    # The preload and the script must name the same URL, or it is fetched twice.
    assert '<link rel="modulepreload" href="/bundle/app.js?v=abc123" />' in html
    assert html.count("modulepreload") == 1
    # The hand-written block is replaced, not appended to.
    assert "/stale.js" not in html
    # The absorbed modules are gone: a second copy would carry its own state.
    assert not (dist / "main.js").exists()
    assert not (dist / "views" / "home.js").exists()

    app = (dist / "bundle" / "app.js").read_text(encoding="utf-8")
    assert "const $ = () => null;" in app
    assert "const viewHome = () => $();" in app
    # A lazy route stays lazy — bundling it into the shell would undo the split.
    assert "function viewGraph" not in app
    assert 'import("/bundle/route-views-graph.js?v=abc123")' in app


def test_build_keeps_worker_modules_on_disk(monkeypatch, tmp_path):
    """A Worker is a separate realm that fetches its own graph.

    Its modules cannot be replaced by a bundle reference, and its copy being a
    second instance is the design rather than an accident. The `new URL(…)` that
    locates it is resolved against `import.meta.url`, which inside a bundle is
    the bundle's URL — so the path has to stop being relative to the module that
    wrote it.
    """
    src = _fixture_app(tmp_path)
    dist = _use_fixture(monkeypatch, tmp_path, src)

    build_dist.build()

    assert (dist / "lib" / "workers" / "graph-layout-worker.js").is_file()
    assert (dist / "lib" / "core" / "layout.js").is_file()
    route = (dist / "bundle" / "route-views-graph.js").read_text(encoding="utf-8")
    assert 'new URL("/lib/workers/graph-layout-worker.js", import.meta.url)' in route


#: Gzipped bytes the landing page may cost. The unbundled app shipped 122 KB
#: across 39 responses; the same modules concatenated and gzipped as one stream
#: measured 94 KB. This is the wire-side budget — tools/js-budget.mjs bounds
#: total source on disk, which is a different question.
_LANDING_GZIP_LIMIT = 120_000


def _lazy_route_bytes(bundles, sources, module):
    """Count each emitted static dependency once, excluding the cached app."""
    (entry,) = [name for name, text in sources.items() if f"\n// {module}\n" in text]
    pending = [entry]
    seen = {"app.js"}
    total = 0
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        packed = bundles / f"{name}.gz"
        total += (packed if packed.exists() else bundles / name).stat().st_size
        pending.extend(re.findall(r'^import \{[^}]+\} from "/bundle/([^"?]+\.js)(?:\?[^"\n]*)?";', sources[name], re.M))
    return total


def test_landing_page_costs_one_request_within_budget(monkeypatch, tmp_path):
    """Measured against the real app, not a fixture.

    The bundling exists for one number: how much the browser has to ask for
    before the landing page can render. A fixture cannot regress that.
    """
    monkeypatch.setattr(build_dist, "DIST", tmp_path / "dist")
    monkeypatch.setattr(build_dist, "TMP", tmp_path / "dist.tmp")
    monkeypatch.setattr(build_dist, "_asset_version", lambda: "abc123")
    monkeypatch.setattr(build_dist, "_minify_css", lambda text: text)

    build_dist.build()
    dist = tmp_path / "dist"
    html = (dist / "index.html").read_text(encoding="utf-8")

    # Count the links, not the word: the shell's inline preflight also mentions
    # "modulepreload", and a substring match would call that a regression when
    # the number of requests has not moved at all.
    assert html.count('<link rel="modulepreload"') == 1
    assert 'src="/bundle/app.js?v=abc123"' in html
    # The landing route must also stay out of the route-hint table, or the shell
    # would inject further bundle requests at runtime that the count above, being
    # static, would never see.
    hints = json.loads(re.search(r'id="route-hints">(.*?)</script>', html, re.DOTALL).group(1))
    assert "/" not in hints
    packed = (dist / "bundle" / "app.js.gz").stat().st_size
    assert packed <= _LANDING_GZIP_LIMIT, f"landing bundle is {packed} gzipped bytes"
    bundles = dist / "bundle"
    sources = {path.name: path.read_text(encoding="utf-8") for path in bundles.glob("*.js")}
    limits = {"my-tools.js": 70_000, "tool.js": 50_000, "lists.js": 35_000, "toolforms.js": 45_000}
    sizes = {module: _lazy_route_bytes(bundles, sources, module) for module in limits}
    assert all(0 < sizes[module] <= limit for module, limit in limits.items()), sizes
    assert any(re.search(r"^export \{[^}]*\bviewNotFound\b", text, re.M) for text in sources.values() if "\n// static.js\n" in text)



def test_js_build_preserves_template_literal_class_spacing():
    source = 'const html = `<a class="${base}${current ? " is-active" : ""}" href="/x">x</a>`;\n'
    assert build_dist._minify_js(source) == source


def test_build_rejects_a_module_it_cannot_bundle(monkeypatch, tmp_path):
    """Unsupported syntax stops the build rather than being mangled quietly.

    `export *` forwards a namespace that concatenation into one shared scope has
    no way to represent. Stripping the `export` keyword the way every other
    declaration is handled would leave `* from "…"`, so this has to be a loud
    failure the day someone writes one.
    """
    src = _fixture_app(tmp_path)
    (src / "views" / "home.js").write_text('export * from "../lib/core/dom.js";\n', encoding="utf-8")
    _use_fixture(monkeypatch, tmp_path, src)

    with pytest.raises(bundle_modules.BundleError, match=r"export \*"):
        build_dist.build()


def test_build_rejects_a_name_declared_twice_in_one_bundle(monkeypatch, tmp_path):
    """Two modules sharing a bundle share a scope, so they cannot share a name.

    Renaming automatically would mean rewriting identifiers, which is where a
    regex-driven bundler stops being trustworthy — so the build asks for the
    rename in source instead. The check is per bundle on purpose: two routes
    that never meet are free to both call a local helper the same thing.
    """
    src = _fixture_app(tmp_path)
    (src / "views" / "home.js").write_text(
        'import { $ } from "../lib/core/dom.js";\n'
        "const settle = () => $();\n"
        "export const viewHome = () => settle();\n",
        encoding="utf-8",
    )
    # Same name, but in a lazy route's private module: a different scope, fine.
    _use_fixture(monkeypatch, tmp_path, src)
    build_dist.build()

    # Now put the clash inside one bundle.
    (src / "main.js").write_text(
        'import { $ } from "./lib/core/dom.js";\n'
        'import { viewHome } from "./views/home.js";\n'
        "const settle = () => $();\n"
        "export const boot = () => settle() && viewHome();\n",
        encoding="utf-8",
    )
    with pytest.raises(bundle_modules.BundleError, match="settle"):
        build_dist.build()


def test_build_rejects_an_emitted_import_that_points_nowhere(monkeypatch, tmp_path):
    """Bundling deletes the standalone copy of everything it absorbs.

    A file the bundler does not rewrite — a Worker's own module, say — can be
    left importing something that no longer exists on disk. That is invisible
    until a user hits the one route that loads it, so the build checks instead.
    """
    src = _fixture_app(tmp_path)
    (src / "lib" / "workers" / "graph-layout-worker.js").write_text(
        'import { gone } from "../core/missing.js";\nself.onmessage = () => gone();\n', encoding="utf-8"
    )
    _use_fixture(monkeypatch, tmp_path, src)

    with pytest.raises(SystemExit, match="missing.js"):
        build_dist.build()


def _styled_shell(tmp_path):
    """A shell whose global stylesheets use the real deferred-style block."""
    src = tmp_path / "public_html"
    (src / "styles").mkdir(parents=True)
    (src / "data").mkdir(parents=True)
    (src / "index.html").write_text(
        '<!doctype html>\n'
        '\t\t<link rel="preload" href="/styles/tokens.css" as="style" data-deferred-style />\n'
        '\t\t<link rel="preload" href="/styles/organisms.css" as="style" data-deferred-style />\n'
        '\t\t<noscript>\n'
        '\t\t\t<link rel="stylesheet" href="/styles/tokens.css" />\n'
        '\t\t\t<link rel="stylesheet" href="/styles/organisms.css" />\n'
        '\t\t</noscript>\n'
        '<script type="module" src="/main.js"></script>\n',
        encoding="utf-8",
    )
    (src / "main.js").write_text("export const boot = () => 1;\n", encoding="utf-8")
    # Cascade order matters: organisms.css is meant to win.
    (src / "styles" / "tokens.css").write_text("a { color: red; }\n", encoding="utf-8")
    (src / "styles" / "organisms.css").write_text("a { color: blue; }\n", encoding="utf-8")
    (src / "styles" / "statistics.css").write_text(".stat { color: green; }\n", encoding="utf-8")
    (src / "data" / "changelog.json").write_text("{}\n", encoding="utf-8")
    (src / "data" / "deployments.json").write_text("{}\n", encoding="utf-8")
    return src


def test_the_global_stylesheets_ship_as_one_file(monkeypatch, tmp_path):
    """Six layers that always load together are six responses for one thing.

    They stay separate under `public_html/`, which is where they are edited;
    only the served copy is merged.
    """
    src = _styled_shell(tmp_path)
    dist = _use_fixture(monkeypatch, tmp_path, src)
    build_dist.build(None)

    merged = (dist / "styles" / "app.css").read_text(encoding="utf-8")
    # Cascade order, not alphabetical or filesystem order.
    assert merged.index("red") < merged.index("blue")
    # The layers must not also be served under their own urls, or the same
    # rules arrive twice and whichever loads last wins by accident.
    assert not (dist / "styles" / "tokens.css").exists()
    assert not (dist / "styles" / "organisms.css").exists()
    # A route stylesheet is not global and is left alone.
    assert (dist / "styles" / "statistics.css").exists()

    shell = (dist / "index.html").read_text(encoding="utf-8")
    assert shell.count("data-deferred-style") == 1
    assert shell.count('<link rel="stylesheet" href="/styles/app.css') == 1
    assert "/styles/tokens.css" not in shell


def test_a_global_stylesheet_the_shell_names_but_does_not_exist_fails_the_build(monkeypatch, tmp_path):
    """Silently dropping it would ship a page missing a whole design layer."""
    src = _styled_shell(tmp_path)
    (src / "styles" / "organisms.css").unlink()
    _use_fixture(monkeypatch, tmp_path, src)

    with pytest.raises(SystemExit, match="organisms.css"):
        build_dist.build(None)


@pytest.mark.parametrize("version", ['private-sentinel"<>', "a&b", "a#b", "v\n", "x" * 129])
def test_asset_version_rejects_unsafe_values_without_echoing_them(monkeypatch, version):
    monkeypatch.setenv("TOOLHUB_ASSET_VERSION", version)
    with pytest.raises(SystemExit, match="TOOLHUB_ASSET_VERSION") as error:
        build_dist._asset_version()
    assert version not in str(error.value)


def test_asset_version_accepts_unreserved_url_characters(monkeypatch):
    monkeypatch.setenv("TOOLHUB_ASSET_VERSION", "build_2.1-rc~0")
    assert build_dist._asset_version() == "build_2.1-rc~0"


@pytest.mark.parametrize("name", [".env", ".env.production", "data/client.PEM", "data/credentials.json", ".git/config"])
def test_build_rejects_private_assets(monkeypatch, tmp_path, name):
    src = _fixture_app(tmp_path)
    _use_fixture(monkeypatch, tmp_path, src)
    target = src / name
    target.parent.mkdir(exist_ok=True)
    target.write_text("private-sentinel", encoding="utf-8")
    with pytest.raises(SystemExit, match="private asset"):
        build_dist.build()


@pytest.mark.parametrize("source", ["data/link.txt", "views/link", "release"])
def test_build_never_follows_asset_or_manifest_symlinks(monkeypatch, tmp_path, source):
    src = _fixture_app(tmp_path)
    _use_fixture(monkeypatch, tmp_path, src)
    (tmp_path / "outside").write_text("private-sentinel", encoding="utf-8")
    target = tmp_path if source == "views/link" else tmp_path / "outside"
    link = (tmp_path if source == "release" else src) / source
    link.symlink_to(target)
    with pytest.raises(SystemExit, match="symlink"):
        build_dist.build(link if source == "release" else None)


@pytest.mark.parametrize("marker", ["TOOLHUB_SECRET_KEY", "DIGEST_SIGNING_SECRET", "WIKIMEDIA_ACCESS_TOKEN", "TOOLHUB_DB_URL"])
def test_final_scan_keeps_previous_distribution_on_private_manifest(monkeypatch, tmp_path, marker):
    src = _fixture_app(tmp_path)
    dist = _use_fixture(monkeypatch, tmp_path, src)
    build_dist.build()
    previous = (dist / "index.html").read_bytes()
    manifest = tmp_path / "staged.json"
    manifest.write_text(json.dumps({marker: "private-sentinel"}), encoding="utf-8")
    with pytest.raises(SystemExit, match="private material") as error:
        build_dist.build(manifest)
    assert "private-sentinel" not in str(error.value)
    assert (dist / "index.html").read_bytes() == previous
    assert not (dist / "data/deployments.json").exists()


def test_final_scan_checks_generated_bundles(monkeypatch, tmp_path):
    src = _fixture_app(tmp_path)
    _use_fixture(monkeypatch, tmp_path, src)
    monkeypatch.setattr(bundle_modules, "render", lambda *_args: "const key = 'VITE_TOOLHUB_GITHUB_TOKEN';")
    with pytest.raises(SystemExit, match="private material"):
        build_dist.build()


@pytest.mark.parametrize(
    "edge",
    [
        'import { x } from "../outside.js";',
        'export const boot = () => import("../outside.js");',
        'export const boot = () => new URL("../outside.js", import.meta.url);',
    ],
)
def test_build_rejects_modules_outside_the_public_tree_before_reading_them(monkeypatch, tmp_path, edge):
    src = _fixture_app(tmp_path)
    _use_fixture(monkeypatch, tmp_path, src)
    (src / "main.js").write_text(edge, encoding="utf-8")
    (tmp_path / "outside.js").write_bytes(b"\xff")
    with pytest.raises(bundle_modules.BundleError, match="outside"):
        build_dist.build()
