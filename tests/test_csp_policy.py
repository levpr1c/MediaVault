"""The CSP contract: `src/app/csp.py` + the templates it has to match.

`CSP_POLICY` is the ONLY place the policy text lives — the security-headers middleware
in `src/app/__init__.py` puts it on every response. So two things must never drift
apart, and neither of them fails loudly in a browser:

1. **A hash of an inline `<script>` block.** If it stops matching the template bytes, the
   browser silently refuses to run the block: no exception, no console error you would
   recognise as "the policy is stale", just a page that no longer initialises. This file
   re-reads the templates and recomputes every hash.
2. **An inline event handler.** `onclick="…"` is `script-src-attr` and can never be
   covered by a hash, so a single reintroduced attribute silently re-opens what the whole
   pass exists to close. This file asserts there are none left.

Pass 1 moved every constant block out of the shells (effects boot, log level, `CONFIG`,
CSRF fetch hook, `CMHeader`, the tagfetch auto-fetch cluster) and every handler into a
delegated dispatcher. Pass 2 then moved those files themselves into the TypeScript bundle
(`static/vue/src/shell/`), so the hash list is EMPTY and **no template carries an inline
`<script>` at all**. The machinery stays: hashing is the correct escape hatch for the next
block that must run before a file can be fetched, and the assertion below is what makes
"empty" a guarantee rather than a hope.
"""

import re
from pathlib import Path

from app.csp import CSP_POLICY, INLINE_SCRIPT_HASHES, _hash_for

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / 'templates'

SCRIPT_RE = re.compile(r'<script\b(?P<attrs>[^>]*)>(?P<body>.*?)</script>', re.S)
TYPE_RE = re.compile(r'''type\s*=\s*["'](?P<type>[^"']+)["']''', re.I)
SRC_RE = re.compile(r'\bsrc\s*=', re.I)

#: `type` values the parser does NOT execute. A JSON data block is exactly how per-render
#: server data is handed to JavaScript now (`#mv-boot-config`, `data-home-config`), and
#: CSP does not apply to a script element that is never "prepared" as a script.
NON_EXECUTABLE_TYPES = frozenset({
    'application/json',
    'application/ld+json',
    'text/template',
    'text/plain',
    'text/x-template',
})

#: Every inline handler attribute this repository ever used. Kept explicit so a future
#: `onbeforetoggle=` is caught by review rather than by this list.
HANDLER_RE = re.compile(
    r'\son(?:click|dblclick|submit|input|change|keydown|keyup|keypress|contextmenu'
    r'|mousedown|mouseup|mouseover|mouseout|mouseenter|mouseleave|focus|blur'
    r'|load|error|scroll|touchstart|touchend)=',
    re.I,
)


def _policy_directives() -> dict[str, str]:
    out: dict[str, str] = {}
    for part in CSP_POLICY.split(';'):
        part = part.strip()
        if not part:
            continue
        name, _, value = part.partition(' ')
        out[name] = value
    return out


def _template_files() -> list[Path]:
    return sorted(TEMPLATES.rglob('*.html'))


def _source(path: Path) -> str:
    """Template text with Jinja comments removed.

    `{# … #}` never reaches the browser, and several of them quote the very things
    these tests hunt for ("this used to be an inline <script>", "an inline onclick
    cannot be hashed"). Scanning the raw file would flag prose as a violation.
    """
    return re.sub(r'\{#.*?#\}', '', path.read_text(encoding='utf-8'), flags=re.S)


def _inline_script_bodies() -> list[tuple[Path, str]]:
    """Every executable inline `<script>` block in `templates/**`, byte for byte."""
    out: list[tuple[Path, str]] = []
    for path in _template_files():
        source = _source(path)
        for match in SCRIPT_RE.finditer(source):
            attrs = match.group('attrs')
            if SRC_RE.search(attrs):
                continue
            type_match = TYPE_RE.search(attrs)
            if type_match and type_match.group('type').strip().lower() in NON_EXECUTABLE_TYPES:
                continue
            out.append((path, match.group('body')))
    return out


# ── the policy string ──────────────────────────────────────────────────────


def test_policy_has_the_required_directives():
    directives = _policy_directives()
    assert directives['default-src'] == "'self'"
    assert directives['object-src'] == "'none'"
    assert directives['base-uri'] == "'none'"
    assert directives['form-action'] == "'self'"
    assert directives['frame-ancestors'] == "'none'"


def test_script_src_is_self_plus_hashes_and_nothing_else():
    script_src = _policy_directives()['script-src']
    sources = script_src.split()
    assert sources[0] == "'self'"
    assert "'unsafe-inline'" not in sources, 'script-src-attr/script-src must not be open'
    assert "'unsafe-eval'" not in sources
    assert all(s.startswith("'sha256-") and s.endswith("'") for s in sources[1:])


def test_script_src_lists_every_declared_hash():
    script_src = _policy_directives()['script-src']
    for digest in INLINE_SCRIPT_HASHES:
        assert digest in script_src, f'{digest} is declared but missing from the policy'


def test_deliberate_relaxations_are_exactly_the_documented_ones():
    directives = _policy_directives()
    # Vue SFC styles ship as files, but the legacy templates still use style="…"
    # attributes and per-page <style> blocks — a documented exception.
    assert directives['style-src'] == "'self' 'unsafe-inline'"
    # Remote CDN previews, the data: SVGs in portal/content-mgmt CSS, and the
    # upload dialog's local blob: object URL preview (without blob: the preview
    # area stays blank instead of failing loudly).
    assert directives['img-src'] == "'self' https: data: blob:"
    # Remote video previews play in the hover overlay / lightbox; blob: covers
    # the upload dialog's local video preview.
    assert directives['media-src'] == "'self' https: blob:"
    # Font FILES come from the Vite bundles (`@fontsource/unbounded` + the per-build
    # style.css; `static/fonts/` was deleted 2026-11-15), and Vite inlines the small
    # woff2 subsets as base64 in three builds (measured: portal, mediavault,
    # settings) — without `data:` the portal silently falls back to a system face.
    assert directives['font-src'] == "'self' data:"
    # Every fetch and every SSE stream is same-origin; if that changes it must be argued
    # for in this test in the same commit.
    assert directives['connect-src'] == "'self'"


# ── hash mechanism ─────────────────────────────────────────────────────────


def test_hash_for_matches_sha256_of_the_exact_bytes():
    # Known answer: sha256('') base64 = 47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=
    assert _hash_for('') == "'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU='"
    assert _hash_for('a') == "'sha256-ypeBEsobvcr6wjGzmiPcTaeG7/gUfE5yuYB3ha/uSLs='"


def test_declared_hashes_are_exactly_the_inline_blocks_in_the_templates():
    """THE DRIFT TEST. A one-byte edit in a template must fail here, not in a browser."""
    computed = tuple(_hash_for(body) for _, body in _inline_script_bodies())
    assert computed == tuple(INLINE_SCRIPT_HASHES), (
        'templates/** and csp.INLINE_SCRIPT_HASHES disagree — either move the block into '
        'a built script under static/vue/src/shell/, or add its _hash_for() to the tuple'
    )


# ── the shells ─────────────────────────────────────────────────────────────


def test_no_template_carries_an_inline_event_handler():
    offenders = [
        f'{path.relative_to(ROOT)}: {match.group(0).strip()}'
        for path in _template_files()
        for match in HANDLER_RE.finditer(_source(path))
    ]
    assert offenders == [], (
        'inline handlers cannot be hashed (script-src-attr). Use data-action="…" and add '
        'an entry to static/vue/src/shell/actions.ts instead: ' + ', '.join(offenders)
    )


def test_no_template_carries_an_inline_script_block():
    """Nothing is inline any more — the CSRF hook became a built file too.

    It used to be the one hashed survivor because it had to install before login and the
    anonymous static gate would 404 a file for it. It is
    `static/vue/src/shell/csrfFetch.ts` now, built into `/static/dist/shell/boot.js`,
    which the gate serves to an anonymous session by exact path
    (`app/static_cache.py`). So: zero inline blocks, zero hashes, and this assertion is
    what keeps it that way.
    """
    found = sorted({str(path.relative_to(ROOT)) for path, _ in _inline_script_bodies()})
    assert found == [], f'unexpected inline <script> blocks: {found}'


def test_moved_blocks_are_referenced_by_the_shells_that_used_them():
    """The other half of the move: hashing is pointless if the file is not loaded."""
    expected = {
        # boot is the pre-paint entry; every surviving shell loads it in <head>.
        # `base.html` used to be in this table with `/static/dist/lightbox.js` as
        # well; both the template and the three pages that extended it were
        # deleted on 2026-11-15, and nothing loads the lightbox IIFE any more (the
        # SPA entries mount the lightbox themselves via `mountLightbox()`).
        'home.html': ['/static/dist/shell/boot.js'],
        'login.html': ['/static/dist/shell/boot.js'],
        'setup.html': ['/static/dist/shell/boot.js'],
        # the four SPA shells need the CSRF hook in boot.js: they POST through raw
        # fetch(), not shared/api.ts.
        'mediavault.html': [
            '/static/dist/shell/boot.js',
            '/static/dist/mediavault/assets/mediavault.js',
        ],
        'admin.html': ['/static/dist/shell/boot.js', '/static/dist/admin/assets/admin.js'],
        'content-mgmt.html': [
            '/static/dist/shell/boot.js',
            '/static/dist/content-mgmt/assets/content-mgmt.js',
        ],
        'settings.html': ['/static/dist/shell/boot.js', '/static/dist/settings/assets/settings.js'],
    }
    for name, scripts in expected.items():
        source = (TEMPLATES / name).read_text(encoding='utf-8')
        for script in scripts:
            assert script in source, f'{name} no longer loads {script}'


def test_home_hands_the_console_config_over_as_a_data_attribute():
    source = (TEMPLATES / 'home.html').read_text(encoding='utf-8')
    assert 'data-home-config=' in source
    assert 'MV_HOME_CONFIG' not in source


def test_no_template_emits_the_deleted_boot_config_block():
    """`#mv-boot-config` was `base.html`'s block and went with that template.

    `src/shell/bootConfig.ts` (removed 2026-12-25 as dead code) used to turn such
    a block into `window.CONFIG`, but as of 2026-11-15 it had NO reader left to serve: the last
    two (`Lightbox.vue` `cacheBuster` / `isAdmin`, `useMediaUrl.ts`
    `cacheBuster`) were removed with the lightbox build step, because both read
    `undefined` on every SPA page and had done since the SPA pages stopped loading
    `dist/lightbox.js`. The lightbox now takes `isAdmin` from `data-role` on the
    mount element. So a block is still ALLOWED to exist — re-adding it is a
    decision rather than an accident — but nothing consumes one today, and this
    pin is what keeps that from happening quietly.
    """
    offenders = [
        str(path.relative_to(ROOT))
        for path in _template_files()
        if 'mv-boot-config' in _source(path)
    ]
    assert offenders == [], f'unexpected #mv-boot-config emitters: {offenders}'


def test_every_shell_renders_the_role_once_on_the_mount_element():
    """The tri-state in `shared/perms.ts` is only as good as this attribute."""
    expected = {
        'mediavault.html': 'data-role="{{ mv_role }}"',
        'admin.html': "data-role=\"{{ session.get('role', '') }}\"",
        'content-mgmt.html': "data-role=\"{{ session.get('role', '') }}\"",
        'settings.html': "data-role=\"{{ session.get('role', '') }}\"",
    }
    for name, fragment in expected.items():
        source = (TEMPLATES / name).read_text(encoding='utf-8')
        assert fragment in source, f'{name} does not render the role onto its mount element'
        assert source.count('data-role=') == 1, f'{name} renders the role more than once'


def test_role_checks_treat_god_as_a_superset():
    """`role == 'admin'` hides admin-only UI from the owner's own `god` role."""
    offenders = [
        f'{path.relative_to(ROOT)}:{no}'
        for path in _template_files()
        for no, line in enumerate(_source(path).splitlines(), 1)
        if re.search(r'''role['"]?\)?\s*==\s*['"]admin['"]''', line)
    ]
    assert offenders == [], (
        "use `role in ('admin', 'god')` — `god` is a superset, not a different role: "
        + ', '.join(offenders)
    )
