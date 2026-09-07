"""JoyReactor client selection factory.

Single shared home for the authenticated-vs-anonymous client choice
(cloned from ``app.services.content_search_gallery._get_joyreactor_client``).

The two client classes intentionally stay separate (different auth /
rate-limit / NSFW behavior) — this factory only picks one.

Imports are LAZY (inside the function) on purpose: tests monkeypatch
``backends.joyreactor.client.GraphQLClient`` and
``backends.joyreactor.graphql_no_login.JoyReactorGraphQLNoLogin`` class
attributes, so the names must be resolved at call time, not at module
import time.
"""


async def get_joyreactor_client(settings: dict):
    """Build a JoyReactor GraphQL client (authenticated or anonymous)."""
    credentials = settings.get('credentials', {}).get('joyreactor', {})
    username = credentials.get('username', '')
    password = credentials.get('password', '')
    if username and password:
        from backends.joyreactor.client import GraphQLClient
        client = GraphQLClient(username=username, password=password)
        await client.login()
    else:
        from backends.joyreactor.graphql_no_login import JoyReactorGraphQLNoLogin
        client = JoyReactorGraphQLNoLogin()
    return client
