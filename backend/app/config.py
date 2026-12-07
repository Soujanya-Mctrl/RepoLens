from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[1] / ".env",
        extra="ignore",
    )

    llm_base_url: str = "http://localhost:11434/v1"
    llm_api_key: str = "ollama"
    llm_model: str = "qwen3:4b-instruct"

    github_api_base_url: str = "https://api.github.com"
    github_token: str | None = None
    github_timeout_seconds: float = 15.0
    github_max_file_bytes: int = 200_000

    sqlite_db_path: Path = Path(__file__).resolve().parents[1] / ".repolens.db"

    groq_base_url: str = "https://api.groq.com/openai/v1"
    groq_api_key: str | None = None
    groq_model: str = "llama-3.3-70b-versatile"
