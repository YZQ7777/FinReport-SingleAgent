from datetime import datetime
from typing import Optional

import yfinance as yf

from app.config import settings
from app.models import StockSnapshot
from app.services.cache_store import get_cached_json, set_cached_json


def _to_float(value) -> Optional[float]:
    try:
        if value is None:
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def get_stock_snapshot(ticker: str) -> StockSnapshot:
    symbol = ticker.strip().upper()
    cached = get_cached_json("price", symbol)
    if cached:
        return StockSnapshot(**cached)

    stock = yf.Ticker(symbol)
    info = stock.info or {}

    current_price = _to_float(info.get("currentPrice") or info.get("regularMarketPrice"))
    previous_close = _to_float(info.get("previousClose"))

    daily_change_pct = None
    if current_price is not None and previous_close not in (None, 0):
        daily_change_pct = ((current_price - previous_close) / previous_close) * 100

    snapshot = StockSnapshot(
        ticker=symbol,
        company_name=info.get("longName") or info.get("shortName") or symbol,
        currency=info.get("currency") or "USD",
        current_price=current_price,
        previous_close=previous_close,
        daily_change_pct=daily_change_pct,
        market_cap=_to_float(info.get("marketCap")),
        pe_ratio=_to_float(info.get("trailingPE")),
        captured_at=datetime.utcnow(),
    )
    set_cached_json(
        "price",
        symbol,
        snapshot.model_dump(mode="json"),
        ttl_seconds=settings.price_cache_ttl_seconds,
    )
    return snapshot
