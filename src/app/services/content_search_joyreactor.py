"""JoyReactor search helper — extracted from content_search.

Search via the JoyReactor GraphQL API (authenticated or anonymous).
"""

from ..helpers import log_debug_red


async def search_joyreactor(query, page=1, settings=None):
    """Поиск через JoyReactor GraphQL API."""
    log_debug_red('[ContentSearch] search_joyreactor: query="%s" page=%d', query, page)

    credentials = (settings or {}).get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')
    log_debug_red('[ContentSearch] search_joyreactor: auth=%s', 'credentials' if username else 'anonymous')

    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()

    result = await client.search(query=query, page=page)

    posts = []
    for p in result.results:
        # Fallback: use file_previews when preview_url/file_url are empty
        # (happens for all-video posts where file_url is None, or posts
        # with no parseable attributes)
        preview_url = p.preview_url or ''
        file_url = p.file_url or ''
        if (not preview_url or not file_url) and p.file_previews:
            first = p.file_previews[0]
            if not preview_url:
                preview_url = first.get('preview_url', '')
            if not file_url:
                file_url = first.get('url', '')

        posts.append({
            'id': str(p.numeric_id),
            'title': p.text or '',
            'tags': [t.name for t in p.tags],
            'preview_url': preview_url,
            'file_url': file_url,
            'source': 'joyreactor',
            'rating': p.rating,
            'nsfw': p.nsfw,
            'file_count': p.file_count,
        })

    log_debug_red('[ContentSearch] search_joyreactor: %d results total=%d', len(posts), result.total)
    return {'results': posts, 'total': result.total}
