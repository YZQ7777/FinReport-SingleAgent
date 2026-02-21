from openai import OpenAI

from app.config import settings
from app.models import NewsItem, StockSnapshot


def _market_cap_str(cap: float | None) -> str:
    if cap is None:
        return "N/A"
    if cap >= 1e12:
        return f"{cap / 1e12:.2f}T"
    if cap >= 1e9:
        return f"{cap / 1e9:.2f}B"
    if cap >= 1e6:
        return f"{cap / 1e6:.2f}M"
    return f"{cap:.2f}"


def _infer_sentiment(report_text: str) -> str:
    bullish = ["看涨", "买入", "增持", "上行", "乐观"]
    bearish = ["看跌", "卖出", "减持", "下行", "悲观"]

    if any(token in report_text for token in bullish):
        return "bullish"
    if any(token in report_text for token in bearish):
        return "bearish"
    return "neutral"


def infer_sentiment(report_text: str) -> str:
    return _infer_sentiment(report_text)


def build_prompt(stock: StockSnapshot, news: list[NewsItem]) -> str:
    news_lines = []
    for i, item in enumerate(news, start=1):
        news_lines.append(f"[{i}] {item.title} | 来源: {item.source} | 日期: {item.date} | 链接: {item.url}")
    news_context = "\n".join(news_lines) if news_lines else "暂无相关新闻。"

    return f"""你是专业的二级市场研究员。请基于给定数据，输出一份中文 Markdown 研报。

约束:
1. 仅根据输入数据分析，不要虚构财务指标或新闻。
2. 报告长度 300-600 字。
3. 必须包含这些二级标题:
## 股票概况
## 新闻解读
## 投资建议
## 风险提示
4. 在“投资建议”中明确给出: 看涨 / 中性 / 看跌 之一，并说明依据。
5. 【重要指令】在陈述来自具体新闻的事实时，**必须在句子末尾使用 [1], [2] 的形式标出新闻来源的序号**，例如：“近期苹果产品销量大增[1]。”

股票数据:
- 代码: {stock.ticker}
- 公司名: {stock.company_name}
- 币种: {stock.currency}
- 当前价: {stock.current_price}
- 前收: {stock.previous_close}
- 日涨跌幅(%): {stock.daily_change_pct}
- 市值: {_market_cap_str(stock.market_cap)}
- 市盈率: {stock.pe_ratio}
- 抓取时间(UTC): {stock.captured_at.isoformat()}

新闻列表:
{news_context}
"""


def generate_report(stock: StockSnapshot, news: list[NewsItem]) -> tuple[str, str]:
    if not settings.llm_api_key:
        raise ValueError("Missing LLM_API_KEY in environment.")

    client = OpenAI(api_key=settings.llm_api_key, base_url=settings.llm_base_url)
    prompt = build_prompt(stock, news)

    resp = client.chat.completions.create(
        model=settings.llm_model_id,
        temperature=0.3,
        messages=[
            {"role": "system", "content": "你输出结构化、谨慎、可追溯的投资分析。"},
            {"role": "user", "content": prompt},
        ],
    )

    content = (resp.choices[0].message.content or "").strip()
    sentiment = _infer_sentiment(content)
    return content, sentiment


def stream_report_tokens(stock: StockSnapshot, news: list[NewsItem]):
    if not settings.llm_api_key:
        raise ValueError("Missing LLM_API_KEY in environment.")

    client = OpenAI(api_key=settings.llm_api_key, base_url=settings.llm_base_url)
    prompt = build_prompt(stock, news)

    stream = client.chat.completions.create(
        model=settings.llm_model_id,
        temperature=0.3,
        stream=True,
        messages=[
            {"role": "system", "content": "你输出结构化、谨慎、可追溯的投资分析。"},
            {"role": "user", "content": prompt},
        ],
    )

    for chunk in stream:
        delta = chunk.choices[0].delta.content if chunk.choices else None
        if delta:
            yield delta


def stream_chat_reply(messages: list, quote: str | None = None):
    if not settings.llm_api_key:
        raise ValueError("Missing LLM_API_KEY in environment.")

    client = OpenAI(api_key=settings.llm_api_key, base_url=settings.llm_base_url)
    
    # 构造完整的对话上下文
    system_prompt = "你是专业的金融研究助手。请基于用户的提问和上下文，给出专业、简明扼要的中文回答。"
    if quote:
        system_prompt += f"\n\n请特别注意，用户在报告中划线引用了以下片段作为提问的上下文：\n“{quote}”\n当你回答时，请结合这段引用内容。"

    api_messages = [{"role": "system", "content": system_prompt}]
    for msg in messages:
        # Pydantic model dict access
        api_messages.append({"role": msg.role, "content": msg.content})

    stream = client.chat.completions.create(
        model=settings.llm_model_id,
        temperature=0.7,
        stream=True,
        messages=api_messages,
    )

    for chunk in stream:
        delta = chunk.choices[0].delta.content if chunk.choices else None
        if delta:
            yield delta
