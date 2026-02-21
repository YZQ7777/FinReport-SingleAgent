# FinReport-Single

一个可在线部署的单页股票研报 Demo：
- 用户输入股票代码（如 `AAPL`）
- 后端拉取 Yahoo Finance 行情和 DuckDuckGo 新闻
- 调用 LLM 生成结构化中文 Markdown 报告
- 前端展示“循环步骤日志（Thought/Action/Observation）”和 Markdown 渲染后的报告

## 练习动机

这个项目是我做 Agent 工程化练习的一个最小可运行样例，目标是把“数据抓取 + 推理生成 + 可交互前端”串成一个端到端闭环，并在过程中实践：
- FastAPI 服务拆分与流式接口设计（SSE）
- 前后端状态管理（报告会话、追问上下文）
- 上线前的安全与开源准备（配置模板、敏感信息隔离、错误脱敏）

参考教程：  
https://datawhalechina.github.io/hello-agents

## 目录结构

```text
FinReport-Single/
├── app/
│   ├── main.py
│   ├── config.py
│   ├── models.py
│   └── services/
│       ├── market_data.py
│       ├── news_data.py
│       └── report_generator.py
├── templates/
│   └── index.html
├── static/
│   ├── styles.css
│   └── script.js
├── .env.example
├── .env
├── start.py
├── requirements.txt
└── README.md
```

## API Key 数量

项目只需要 1 个 API Key：
- `LLM_API_KEY`（必需，用于调用大模型）

不需要 Key：
- `ddgs`（DuckDuckGo）
- `yfinance`（Yahoo Finance）

## 查询缓存（SQLite）

项目内置请求级缓存（不是报告存储）：
- 价格缓存：`price:{ticker}`，默认 TTL `120s`
- 新闻缓存：`news:{ticker}:{max_results}`，默认 TTL `900s`

缓存数据库默认路径：`data/cache.db`  
可在 `.env` 配置：

```env
CACHE_DB_PATH=data/cache.db
PRICE_CACHE_TTL_SECONDS=120
NEWS_CACHE_TTL_SECONDS=900
```

说明：
- 报告仍是实时生成，不写入数据库
- 缓存仅用于降低外部数据请求频率和延迟

## 本地运行

```bash
cd FinReport-Single
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
```

先复制模板，再编辑 `.env`：

```bash
copy .env.example .env
```

填入：

```env
LLM_API_KEY=your-real-api-key
LLM_MODEL_ID=deepseek-chat
LLM_BASE_URL=https://api.deepseek.com/v1
```

启动：

```bash
python start.py
```

访问：`http://localhost:8000`

`start.py` 行为：
- 若 `.env` 不存在，启动会直接报错
- 启动 Uvicorn（读取 `APP_HOST` / `APP_PORT`）
- 仅在 `APP_ENV=dev` 时开启 `reload=True`

## API

- `GET /health` 健康检查
- `POST /api/report`

请求体：

```json
{ "ticker": "AAPL" }
```

## 部署建议（在线可访问）

可直接部署到 Render / Railway / Fly.io：
- Build Command: `pip install -r requirements.txt`
- Start Command: `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- 环境变量：按 `.env` 填，至少配置 `LLM_API_KEY`

## 安全提示（公开仓库前）

- 不要提交 `.env`（仓库已默认忽略）
- 使用 `.env.example` 作为配置模板
- 若 API Key 曾暴露，请先在服务商后台轮换后再公开仓库

## 重写拆解逻辑

- 前端只负责输入和展示（`templates` + `static`）
- `main.py` 只做路由编排和错误处理
- `services` 分离三类职责：行情、新闻、报告生成
- `models.py` 保证请求/响应结构稳定
