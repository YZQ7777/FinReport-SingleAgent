import json
import logging
import re
from typing import Iterator

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from app.config import settings
from app.models import ReportRequest, ReportResponse, TraceStep, ChatRequest
from pydantic import ValidationError
from app.services.cache_store import init_cache_db
from app.services.market_data import get_stock_snapshot
from app.services.news_data import get_stock_news
from app.services.report_generator import generate_report, infer_sentiment, stream_report_tokens

app = FastAPI(title=settings.app_name)
app.mount("/static", StaticFiles(directory="static"), name="static")
templates = Jinja2Templates(directory="templates")
logger = logging.getLogger(__name__)
TICKER_PATTERN = re.compile(r"^[A-Z0-9][A-Z0-9.-]{0,9}$")


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    return response


@app.on_event("startup")
def startup() -> None:
    init_cache_db()


@app.get("/", response_class=HTMLResponse)
def index(request: Request):
    return templates.TemplateResponse("index.html", {"request": request, "app_name": settings.app_name})


@app.get("/health")
def health():
    return {
        "status": "ok",
        "app": settings.app_name,
    }


@app.post("/api/report", response_model=ReportResponse)
def create_report(payload: ReportRequest):
    ticker = payload.ticker.strip().upper()
    if not TICKER_PATTERN.fullmatch(ticker):
        raise HTTPException(status_code=400, detail="Invalid ticker format.")

    trace: list[TraceStep] = []
    try:
        trace.append(
            TraceStep(
                loop=1,
                thought=f"先获取 {ticker} 的实时行情，为后续分析准备基础数据。",
                action=f"get_price({ticker})",
                observation="正在获取行情数据...",
            )
        )
        stock = get_stock_snapshot(ticker)
        trace[-1].observation = (
            f"行情获取成功: current_price={stock.current_price}, "
            f"daily_change_pct={stock.daily_change_pct}, market_cap={stock.market_cap}"
        )

        trace.append(
            TraceStep(
                loop=2,
                thought=f"继续获取 {ticker} 的最新相关新闻，补充事件驱动信息。",
                action=f"get_news({ticker}, max_results={settings.news_max_results})",
                observation="正在获取新闻数据...",
            )
        )
        news = get_stock_news(ticker, max_results=settings.news_max_results)
        preview_titles = " | ".join(item.title for item in news[:3]) if news else "无"
        trace[-1].observation = f"新闻获取成功: count={len(news)}, top3={preview_titles}"

        trace.append(
            TraceStep(
                loop=3,
                thought="已收集价格和新闻信息，调用大模型生成结构化中文研报。",
                action=f"generate_report(model={settings.llm_model_id})",
                observation="正在生成报告...",
            )
        )
        report_markdown, sentiment = generate_report(stock, news)
        trace[-1].observation = (
            f"报告生成成功: sentiment={sentiment}, chars={len(report_markdown)}"
        )
    except Exception:
        logger.exception("Report generation failed for ticker=%s", ticker)
        if trace:
            trace[-1].observation = f"{trace[-1].observation} 失败。"
        raise HTTPException(status_code=500, detail="Report generation failed.")

    return ReportResponse(
        ticker=ticker,
        sentiment=sentiment,
        report_markdown=report_markdown,
        stock=stock,
        news=news,
        trace=trace,
    )


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


@app.post("/api/report/stream")
def create_report_stream(payload: ReportRequest):
    ticker = payload.ticker.strip().upper()
    if not TICKER_PATTERN.fullmatch(ticker):
        raise HTTPException(status_code=400, detail="Invalid ticker format.")

    def event_stream() -> Iterator[str]:
        trace: list[TraceStep] = []
        report_text = ""
        try:
            trace.append(
                TraceStep(
                    loop=1,
                    thought=f"先获取 {ticker} 的实时行情，为后续分析准备基础数据。",
                    action=f"get_price({ticker})",
                    observation="正在获取行情数据...",
                )
            )
            yield _sse({"type": "status", "message": "正在获取行情数据..."})
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})

            stock = get_stock_snapshot(ticker)
            trace[-1].observation = (
                f"行情获取成功: current_price={stock.current_price}, "
                f"daily_change_pct={stock.daily_change_pct}, market_cap={stock.market_cap}"
            )
            yield _sse({"type": "status", "message": "行情已获取，开始抓取新闻..."})
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})

            trace.append(
                TraceStep(
                    loop=2,
                    thought=f"继续获取 {ticker} 的最新相关新闻，补充事件驱动信息。",
                    action=f"get_news({ticker}, max_results={settings.news_max_results})",
                    observation="正在获取新闻数据...",
                )
            )
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})

            news = get_stock_news(ticker, max_results=settings.news_max_results)
            preview_titles = " | ".join(item.title for item in news[:3]) if news else "无"
            trace[-1].observation = f"新闻获取成功: count={len(news)}, top3={preview_titles}"
            yield _sse({"type": "status", "message": "新闻已获取，开始生成报告..."})
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})
            yield _sse({"type": "news", "news": [item.model_dump(mode="json") for item in news]})

            trace.append(
                TraceStep(
                    loop=3,
                    thought="已收集价格和新闻信息，调用大模型生成结构化中文研报。",
                    action=f"generate_report(model={settings.llm_model_id})",
                    observation="正在流式生成内容...",
                )
            )
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})
            yield _sse({"type": "status", "message": "大模型正在思考并输出..."})

            for token in stream_report_tokens(stock, news):
                report_text += token
                yield _sse({"type": "token", "token": token})

            sentiment = infer_sentiment(report_text)
            trace[-1].observation = f"报告生成成功: sentiment={sentiment}, chars={len(report_text)}"
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})
            yield _sse(
                {
                    "type": "done",
                    "ticker": ticker,
                    "sentiment": sentiment,
                    "report_markdown": report_text,
                }
            )
        except Exception:
            logger.exception("Streaming report failed for ticker=%s", ticker)
            if trace:
                trace[-1].observation = f"{trace[-1].observation} 失败。"
            yield _sse({"type": "trace", "trace": [step.model_dump(mode="json") for step in trace]})
            yield _sse({"type": "error", "message": "Report generation failed."})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/api/chat/stream")
def create_chat_stream(payload: dict):
    try:
        req = ChatRequest(**payload)
    except ValidationError as e:
        logger.warning("Invalid chat payload: %s", e)
        raise HTTPException(status_code=400, detail="Invalid chat payload.")

    def event_stream() -> Iterator[str]:
        from app.services.report_generator import stream_chat_reply
        try:
            for token in stream_chat_reply(req.messages, req.quote):
                yield _sse({"type": "token", "token": token})
            yield _sse({"type": "done"})
        except Exception:
            logger.exception("Chat stream failed")
            yield _sse({"type": "error", "message": "Chat failed."})

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
