from ddgs import DDGS

from app.config import settings
from app.models import NewsItem
from app.services.cache_store import get_cached_json, set_cached_json


def get_stock_news(ticker: str, max_results: int = 6) -> list[NewsItem]:
    symbol = ticker.strip().upper()
    cache_key = f"{symbol}:{max_results}"
    cached = get_cached_json("news", cache_key)
    if cached:
        return [NewsItem(**item) for item in cached]

    query = f"{symbol} stock latest news"

    items: list[NewsItem] = []
    with DDGS() as ddgs:
        for result in ddgs.news(query, max_results=max_results):
            items.append(
                NewsItem(
                    title=result.get("title", "Untitled"),
                    source=result.get("source", "Unknown"),
                    date=result.get("date", "N/A"),
                    url=result.get("url") or result.get("href") or "",
                )
            )

    set_cached_json(
        "news",
        cache_key,
        [item.model_dump(mode="json") for item in items],
        ttl_seconds=settings.news_cache_ttl_seconds,
    )
    return items
