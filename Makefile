.DEFAULT_GOAL := help
COMPOSE := docker compose
SHELL := /bin/bash

.PHONY: help up down restart build rebuild logs logs-backend logs-frontend ps \
        sh-backend sh-frontend psql migrate migration test lint fmt clean nuke env

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) \
		| awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

env: ## Create .env from .env.example if missing
	@test -f .env || (cp .env.example .env && echo "created .env")

up: env ## Start all services in the background
	$(COMPOSE) up -d

down: ## Stop all containers
	$(COMPOSE) stop

down: ## Stop and remove containers (keeps the db volume)
	$(COMPOSE) down

restart: down up ## Restart everything

build: ## Build images
	$(COMPOSE) build

rebuild: ## Rebuild images from scratch and start
	$(COMPOSE) build --no-cache
	$(COMPOSE) up -d

logs: ## Tail logs for all services
	$(COMPOSE) logs -f

logs-backend: ## Tail backend logs
	$(COMPOSE) logs -f backend

logs-frontend: ## Tail frontend logs
	$(COMPOSE) logs -f frontend

ps: ## Show service status
	$(COMPOSE) ps

sh-backend: ## Shell into the backend container
	$(COMPOSE) exec backend sh

sh-frontend: ## Shell into the frontend container
	$(COMPOSE) exec frontend sh

psql: ## Open psql on the dev database
	$(COMPOSE) exec db psql -U $${POSTGRES_USER:-chess} -d chess

migrate: ## Apply alembic migrations
	$(COMPOSE) exec backend alembic upgrade head

migration: ## Autogenerate a migration: make migration m="add foo"
	@test -n "$(m)" || (echo 'usage: make migration m="message"' && exit 1)
	$(COMPOSE) exec backend alembic revision --autogenerate -m "$(m)"

test: ## Run backend tests
	$(COMPOSE) exec backend pytest

lint: ## Lint backend and frontend
	$(COMPOSE) exec backend ruff check .
	$(COMPOSE) exec frontend npm run lint

fmt: ## Format and autofix backend code
	$(COMPOSE) exec backend ruff format .
	$(COMPOSE) exec backend ruff check --fix .

clean: ## Stop containers and remove orphans
	$(COMPOSE) down --remove-orphans

nuke: ## Stop everything and DELETE the database volume
	$(COMPOSE) down -v --remove-orphans
