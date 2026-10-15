"""Tag alias resolution: canonical tags из 4 источников.

Источники:
  1. E621 API: /tag_aliases.json → {name, alias_id, status: 'active'}
  2. Danbooru API: /tag_aliases.json → {name, alias_id, status: 'approved'}
  3. DeepGHS site_tags dataset (CSV/JSON)
  4. Локальный ~/.config/MediaVault/tag_aliases.json

Используется ТОЛЬКО для local файлов (gallery search, filtering, manual tagging).
НЕ импортируется в content_search.py!

Экспорт: TagAliasResolver
"""

from __future__ import annotations

import csv
import json
import os
from io import StringIO

import httpx

from ..config import HTTP_TIMEOUT_MEDIUM, UA, resolve_proxy_url
from ..helpers import log_debug, log_error

_MAX_CHAIN_DEPTH = 10

_TAG_ALIASES_FILE = os.path.expanduser('~/.config/MediaVault/tag_aliases.json')


class TagAliasResolver:
    """Resolve tag aliases из нескольких источников в canonical tag.

    Внутреннее хранилище: dict[alias] → canonical_tag.
    Цепочки: alias → intermediate → canonical (resolve до упора).

    Example::

        r = TagAliasResolver()
        r.load_from_dict({'large_ass': 'huge_ass', 'big_butt': 'huge_ass'})
        r.resolve('large_ass')      # → 'huge_ass'
        r.expand('huge_ass')        # → ['huge_ass', 'large_ass', 'big_butt']
    """

    def __init__(self) -> None:
        self._aliases: dict[str, str] = {}  # alias → canonical

    # ── Public API ────────────────────────────────────────────────────

    def resolve(self, tag: str) -> str:
        """Resolve tag через цепочку alias → canonical.

        Прерывает цепочку после _MAX_CHAIN_DEPTH шагов (защита от циклов).
        Если tag не найден — возвращает tag as-is.
        """
        if not tag:
            return tag

        current = tag.strip().lower()
        visited: set[str] = set()

        for _ in range(_MAX_CHAIN_DEPTH):
            if current in visited:
                # Cycle detected — break
                break
            visited.add(current)
            canonical = self._aliases.get(current)
            if canonical is None or canonical == current:
                return current
            current = canonical

        return current

    def expand(self, tag: str) -> list[str]:
        """Return [canonical] + все aliases, указывающие на этот canonical.

        Useful for local search: ищем файлы с любым из связанных тегов.
        """
        canonical = self.resolve(tag)
        result = [canonical]
        for alias, target in self._aliases.items():
            if target == canonical and alias != canonical:
                result.append(alias)
        return sorted(set(result))

    # ── Loaders ───────────────────────────────────────────────────────

    def load_from_dict(self, data: dict[str, str]) -> None:
        """Load aliases из dict {alias: canonical}."""
        for alias, canonical in data.items():
            a = alias.strip().lower()
            c = canonical.strip().lower()
            if a and c:
                self._aliases[a] = c

    def load_from_config(self, path: str | None = None) -> int:
        """Load aliases из локального JSON файла (~/.config/MediaVault/tag_aliases.json).

        Формат: {"alias": "canonical", ...}
        Возвращает количество загруженных aliases.
        """
        path = path or _TAG_ALIASES_FILE
        try:
            with open(path) as f:
                data = json.load(f)
            if not isinstance(data, dict):
                return 0
            before = len(self._aliases)
            self.load_from_dict(data)
            loaded = len(self._aliases) - before
            log_debug('TagResolver: loaded %d aliases from %s', loaded, path)
            return loaded
        except FileNotFoundError:
            log_debug('TagResolver: config file not found: %s', path)
            return 0
        except Exception as e:
            log_error('TagResolver: failed to load config %s: %s', path, e)
            return 0

    def load_from_e621(self, limit: int = 500) -> int:
        """Load active aliases из E621 API.

        Endpoint: GET https://e621.net/tag_aliases.json
        Фильтр: status == 'active'
        Формат: {name: alias_name, antecedent_name: original_tag}
        Возвращает количество загруженных aliases.
        """
        url = 'https://e621.net/tag_aliases.json'
        headers = {'User-Agent': UA}
        params = {'limit': min(limit, 500), 'page': 1}

        before = len(self._aliases)
        page = 1

        try:
            while True:
                params['page'] = page
                resp = httpx.get(url, headers=headers, params=params, timeout=HTTP_TIMEOUT_MEDIUM,
                                 proxy=resolve_proxy_url() or None, trust_env=True)
                resp.raise_for_status()
                aliases = resp.json()

                if not aliases:
                    break

                for entry in aliases:
                    if entry.get('status') != 'active':
                        continue
                    name = (entry.get('name') or '').strip().lower()
                    antecedent = (entry.get('antecedent_name') or '').strip().lower()
                    if name and antecedent:
                        self._aliases[name] = antecedent

                if len(aliases) < params['limit']:
                    break
                page += 1

            loaded = len(self._aliases) - before
            log_debug('TagResolver: loaded %d aliases from E621', loaded)
            return loaded
        except Exception as e:
            log_error('TagResolver: failed to load from E621: %s', e)
            return 0

    def load_from_danbooru(self, limit: int = 500) -> int:
        """Load approved aliases из Danbooru API.

        Endpoint: GET https://danbooru.donmai.us/tag_aliases.json
        Фильтр: status == 'approved'
        Формат: {name: alias_name, antecedent_name: original_tag}
        Возвращает количество загруженных aliases.
        """
        url = 'https://danbooru.donmai.us/tag_aliases.json'
        params = {'limit': min(limit, 500), 'page': 1}

        before = len(self._aliases)
        page = 1

        try:
            while True:
                params['page'] = page
                resp = httpx.get(url, params=params, timeout=HTTP_TIMEOUT_MEDIUM,
                                 proxy=resolve_proxy_url() or None, trust_env=True)
                resp.raise_for_status()
                aliases = resp.json()

                if not aliases:
                    break

                for entry in aliases:
                    if entry.get('status') != 'approved':
                        continue
                    name = (entry.get('name') or '').strip().lower()
                    antecedent = (entry.get('antecedent_name') or '').strip().lower()
                    if name and antecedent:
                        self._aliases[name] = antecedent

                if len(aliases) < params['limit']:
                    break
                page += 1

            loaded = len(self._aliases) - before
            log_debug('TagResolver: loaded %d aliases from Danbooru', loaded)
            return loaded
        except Exception as e:
            log_error('TagResolver: failed to load from Danbooru: %s', e)
            return 0

    def load_from_deepghs(self) -> int:
        """Load aliases из DeepGHS site_tags dataset.

        DeepGHS публикует маппинг тегов в формате CSV/JSON.
        Формат CSV: alias,canonical (или name,antecedent_name)
        Формат JSON: {alias: canonical, ...} или [{name: ..., antecedent_name: ...}]

        Скачивает с https://github.com/deepghs/site_tags.
        Возвращает количество загруженных aliases.
        """
        csv_urls = [
            'https://raw.githubusercontent.com/deepghs/site_tags/main/all_rules.csv',
            'https://raw.githubusercontent.com/deepghs/site_tags/main/tag_rules.csv',
        ]

        before = len(self._aliases)

        for url in csv_urls:
            try:
                resp = httpx.get(url, timeout=HTTP_TIMEOUT_MEDIUM,
                                 proxy=resolve_proxy_url() or None, trust_env=True)
                if resp.status_code != 200:
                    continue
                self._parse_deepghs_csv(resp.text)
                break
            except Exception:
                continue

        # Fallback: try JSON
        if len(self._aliases) == before:
            json_urls = [
                'https://raw.githubusercontent.com/deepghs/site_tags/main/all_rules.json',
            ]
            for url in json_urls:
                try:
                    resp = httpx.get(url, timeout=HTTP_TIMEOUT_MEDIUM,
                                     proxy=resolve_proxy_url() or None, trust_env=True)
                    if resp.status_code != 200:
                        continue
                    self._parse_deepghs_json(resp.text)
                    break
                except Exception:
                    continue

        loaded = len(self._aliases) - before
        log_debug('TagResolver: loaded %d aliases from DeepGHS', loaded)
        return loaded

    def _parse_deepghs_csv(self, text: str) -> None:
        """Parse DeepGHS CSV: alias,canonical (or with header)."""
        try:
            reader = csv.reader(StringIO(text))
            header = next(reader, None)
            if header is None:
                return

            # Detect column indices
            h_lower = [c.strip().lower() for c in header]
            name_idx = 0
            antecedent_idx = 1
            for i, h in enumerate(h_lower):
                if h in ('name', 'alias', 'from', 'source'):
                    name_idx = i
                elif h in ('antecedent_name', 'canonical', 'to', 'target', 'destination'):
                    antecedent_idx = i

            for row in reader:
                if len(row) <= max(name_idx, antecedent_idx):
                    continue
                alias = row[name_idx].strip().lower()
                canonical = row[antecedent_idx].strip().lower()
                if alias and canonical and alias != canonical:
                    self._aliases[alias] = canonical
        except Exception as _exc:
            log_error('_parse_deepghs_csv suppressed Exception: %s', _exc)

    def _parse_deepghs_json(self, text: str) -> None:
        """Parse DeepGHS JSON: dict or list of {name, antecedent_name}."""
        try:
            data = json.loads(text)
            if isinstance(data, dict):
                for alias, canonical in data.items():
                    a = alias.strip().lower()
                    c = canonical.strip().lower()
                    if a and c and a != c:
                        self._aliases[a] = c
            elif isinstance(data, list):
                for entry in data:
                    if not isinstance(entry, dict):
                        continue
                    alias = (entry.get('name') or entry.get('alias') or '').strip().lower()
                    canonical = (
                        entry.get('antecedent_name')
                        or entry.get('canonical')
                        or ''
                    ).strip().lower()
                    if alias and canonical and alias != canonical:
                        self._aliases[alias] = canonical
        except Exception as _exc:
            log_error('_parse_deepghs_json suppressed Exception: %s', _exc)

    # ── Info ──────────────────────────────────────────────────────────

    @property
    def count(self) -> int:
        """Количество загруженных aliases."""
        return len(self._aliases)

    def to_dict(self) -> dict[str, str]:
        """Return all aliases as dict (for serialization)."""
        return dict(self._aliases)

    def clear(self) -> None:
        """Clear all loaded aliases."""
        self._aliases.clear()
