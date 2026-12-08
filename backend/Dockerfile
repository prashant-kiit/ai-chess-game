FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Install dependencies against a stub package so this layer is cached
# independently of application code, which arrives via bind mount in dev.
COPY pyproject.toml ./
RUN mkdir -p app && touch app/__init__.py && pip install -e ".[dev]"

COPY . .

EXPOSE 8000

# One worker only — see docs/adr/0005-in-process-connection-registry-caps-one-worker.md
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--reload"]
