"""Read string fields from the generated data.js ARTICLES array."""
import json
import re

from article_visibility import parse_publish_at

ARTICLE_ARRAY = re.compile(r"\bconst\s+ARTICLES\s*=\s*\[")
# Consume full string tokens before scanning delimiters: bodies can contain
# quotes, braces and even text resembling the end of the array.
TOKEN = re.compile(
    r'"(?:\\[\s\S]|[^"\\])*"|\x27(?:\\[\s\S]|[^\x27\\])*\x27'
    r'|\x60(?:\\[\s\S]|[^\x60\\])*\x60|[\w$]+|[{}\[\]:,]'
)


def string_value(token):
    if token.startswith('"'):
        return json.loads(token)
    return token[1:-1]


def read_articles(data):
    array = ARTICLE_ARRAY.search(data)
    if not array:
        return []
    articles = []
    depth = 0
    field = []
    for match in TOKEN.finditer(data, array.end()):
        token = match.group()
        if token == "]" and depth == 0:
            break
        if token in ("{", "["):
            if depth == 0:
                article = {}
            depth += 1
        elif token in ("}", "]"):
            depth -= 1
            if depth == 0:
                articles.append(article)
        elif depth == 1 and token != ",":
            field.append(token)

        if depth == 1 and len(field) == 3 and field[1] == ":":
            key, _, value = field
            if value[0] in "\"'`":
                name = string_value(key) if key[0] in "\"'" else key
                article[name] = string_value(value)
            field.clear()
        if depth == 0 or (depth == 1 and token in (",", "}", "]")):
            field.clear()

    return articles


def article_publication_date(article):
    for key in ("publishedAt", "publishAt", "date"):
        parsed = parse_publish_at(article.get(key))
        if parsed is not None:
            return parsed
    return None
