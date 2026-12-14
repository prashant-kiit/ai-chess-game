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

# --- throwaway: delete with bot/ ---
# The Playwright Bot (bot/). Deleting this block and bot/ leaves a working
# Makefile: nothing above it refers to anything below.
#
# bot-login and bot-resume run on the host, not in a container — a headful
# browser needs a display. Only seed-bot goes through the backend container.

.PHONY: seed-bot bot-deps bot-login bot-logout bot-resume gateway-up gateway-down bot-login-llm ollama-check

BOT_DIR := bot
BOT_PID := $(BOT_DIR)/.run/bot.pid

seed-bot: ## Create the Bot's user from the BOT_* block of .env
	$(COMPOSE) exec backend python -m scripts.seed_bot

# No `## `, so `make help` keeps to the four targets a person types. Neither
# line needs a guard above it: npm is skipped when node_modules is there, and
# `playwright install` is a sub-second no-op once Chromium is in the per-user
# cache — which is not under node_modules, so testing for that would skip the
# install on a tree that has the dependencies and not the browser.
bot-deps:
	@test -d $(BOT_DIR)/node_modules || (cd $(BOT_DIR) && npm install)
	@cd $(BOT_DIR) && npx playwright install chromium

bot-login: bot-deps ## Run the Bot in the foreground: watch it play, Ctrl-C to disconnect
	cd $(BOT_DIR) && npm start

bot-logout: ## Log the Bot out through the UI (SIGTERM to the recorded pid)
	@pid=$$(cat $(BOT_PID) 2>/dev/null); \
	if [ -z "$$pid" ]; then \
		echo "no pidfile at $(BOT_PID) — nothing to log out"; exit 0; \
	fi; \
	if ! kill -0 "$$pid" 2>/dev/null; then \
		echo "stale pidfile: no process $$pid — nothing to log out"; exit 0; \
	fi; \
	kill "$$pid"; \
	echo "SIGTERM to $$pid — it clicks Log out, waits for /login, then exits"

bot-resume: bot-deps ## Like bot-login, but fail if no game is in progress
	cd $(BOT_DIR) && BOT_EXPECT_GAME=1 npm start

gateway-up: ## Start the Bot's Decider gateway (needed by bot-login-llm)
	$(COMPOSE) --profile llm up -d litellm

# Checks; never installs and never pulls. The same stance as bot-login-llm not
# booting the gateway for you: a target that quietly downloaded two gigabytes
# would be harder to reason about than one that names the command and stops.
#
# Reads BOT_DECIDER_MODEL out of .env, because that is the name the Bot will
# actually ask the gateway for — checking a hardcoded one would pass while the
# Bot asked for something that is not there.
ollama-check: ## Check Ollama is serving the model the Decider will ask for
	@model=$$(grep -E '^BOT_DECIDER_MODEL=' .env 2>/dev/null | tail -1 | cut -d= -f2-); \
	model=$${model:-llama3.2:3b}; \
	if ! curl -fsS http://localhost:11434/api/tags >/dev/null 2>&1; then \
		echo "no Ollama on http://localhost:11434"; \
		echo "  install:  brew install ollama"; \
		echo "  serve:    ollama serve"; \
		echo "  pull:     ollama pull $$model"; \
		exit 1; \
	fi; \
	if ! curl -fsS http://localhost:11434/api/tags | grep -q "\"$$model\""; then \
		echo "Ollama is up, but it is not serving $$model"; \
		echo "  pull:     ollama pull $$model"; \
		exit 1; \
	fi; \
	echo "ollama is serving $$model"

# No `## `: the pair above is what a person types, and compose stops it anyway.
gateway-down:
	$(COMPOSE) --profile llm stop litellm

# Deliberately does not start the gateway. A Bot that silently booted a
# container would be harder to reason about than one that says the gateway is
# not there and exits — which is what it does.
bot-login-llm: bot-deps ## Run the Bot with the LLM Decider instead of random
	cd $(BOT_DIR) && BOT_DECIDER=llm npm start

# --- infra: the ephemeral base box (infra/) ---
#
# Neither tf-up nor tf-down passes -auto-approve. Terraform's own prompt is the
# only thing standing between a typo and a ~$0.29/hr instance you forgot about,
# or a box destroyed in the middle of a session.
.PHONY: tf-init tf-plan tf-up tf-check tf-down

TF := terraform -chdir=infra

tf-init: ## Initialise Terraform in infra/ (once per clone)
	$(TF) init

tf-plan: ## Show what applying would change
	$(TF) plan

tf-up: ## Create the base EC2 box, then print how to reach it
	$(TF) apply
	@echo
	@$(TF) output -raw ssh_command; echo

tf-check: ## Prove SSH login works and the box has the compute asked for
	./infra/ssh-check.sh

tf-down: ## Destroy the box — it costs money while it exists
	$(TF) destroy
