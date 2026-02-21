from pathlib import Path

import uvicorn

from app.config import settings


def ensure_env_file() -> None:
    env_path = Path('.env')
    if env_path.exists():
        return
    raise FileNotFoundError(
        ".env not found.\n"
        "Setup steps:\n"
        "1) Copy template: Copy-Item .env.example .env\n"
        "2) Edit .env and set at least:\n"
        "   - LLM_API_KEY=your-llm-api-key\n"
        "   - LLM_MODEL_ID=deepseek-chat\n"
        "   - LLM_BASE_URL=https://api.deepseek.com/v1\n"
        "3) Start again: python start.py"
    )


def main() -> None:
    ensure_env_file()
    reload_enabled = settings.app_env.lower() == "dev"
    uvicorn.run(
        'app.main:app',
        host=settings.app_host,
        port=settings.app_port,
        reload=reload_enabled,
    )


if __name__ == '__main__':
    main()
