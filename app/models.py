from datetime import datetime
from typing import List, Optional, Literal

from pydantic import BaseModel, Field


class ReportRequest(BaseModel):
    ticker: str = Field(min_length=1, max_length=10, description="Stock ticker, e.g. AAPL")


class NewsItem(BaseModel):
    title: str
    source: str
    date: str
    url: str


class StockSnapshot(BaseModel):
    ticker: str
    company_name: str
    currency: str
    current_price: Optional[float]
    previous_close: Optional[float]
    daily_change_pct: Optional[float]
    market_cap: Optional[float]
    pe_ratio: Optional[float]
    captured_at: datetime


class TraceStep(BaseModel):
    loop: int
    thought: str
    action: str
    observation: str


class ReportResponse(BaseModel):
    ticker: str
    sentiment: str
    report_markdown: str
    stock: StockSnapshot
    news: List[NewsItem]
    trace: List[TraceStep]


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=4000)


class ChatRequest(BaseModel):
    messages: List[ChatMessage] = Field(min_length=1, max_length=100)
    quote: Optional[str] = Field(default=None, max_length=2000)
