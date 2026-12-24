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

.PHONY: seed-bot bot-modules bot-deps bot-login bot-logout bot-resume gateway-up gateway-down bot-login-llm bot-login-stockfish bot-login-search bot-login-guided ollama-check assess assess-compare

BOT_DIR := bot

# Which Part the bot-* targets act on: `candidate` (the default) or `baseline`.
# `make bot-login` and `make bot-login PART=baseline` are the two terminals of
# a Bot-vs-Bot game. There is deliberately no target that starts both, and no
# `baseline-login` family — see `.scratch/bot-vs-bot/spec.md#running-it`.
PART ?= candidate
# Which Suite `make assess` runs. An argument and not config: `.env` holds the
# DECIDER block an Assessment reads, and a second EVAL_* block would be a second
# source of truth — see `.scratch/eval-harness/spec.md#running-it`.
SUITE ?= main
# How many **Shards** `make assess` cuts the Suite into: one process each, over
# strided slices, writing one Assessment between them. 1 is one process over the
# whole Suite, which is the only way to measure latency — see ADR-0021.
SHARDS ?= 1
# Recursive, so a `PART=` on the command line is the one that gets upcased.
PART_UPPER = $(shell echo $(PART) | tr a-z A-Z)
BOT_PID = $(BOT_DIR)/.run/$(PART).pid

# No PART: it seeds both Parts' Users, because two seed commands is a setup
# step you forget once and then debug as a login failure.
seed-bot: ## Create both Bots' users from the BOT_* block of .env
	$(COMPOSE) exec backend python -m scripts.seed_bot

# No `## `, so `make help` keeps to the four targets a person types. Neither
# line needs a guard above it: npm is skipped when node_modules is there, and
# `playwright install` is a sub-second no-op once Chromium is in the per-user
# cache — which is not under node_modules, so testing for that would skip the
# install on a tree that has the dependencies and not the browser.
#
# Split in two because `make assess` opens no browser: a bench that downloaded
# Chromium on a fresh clone would be downloading it for something that never
# starts one.
# Also keyed on `node_modules/search`, the path dependency on this repo's own
# Search package: a tree that was installed before `search/` existed has a
# `node_modules` and no symlink, and the symptom is "Cannot find package
# 'search'" at the first Move rather than at install time.
bot-modules:
	@test -d $(BOT_DIR)/node_modules -a -e $(BOT_DIR)/node_modules/search || (cd $(BOT_DIR) && npm install)

bot-deps: bot-modules
	@cd $(BOT_DIR) && npx playwright install chromium

bot-login: bot-deps ## Run the Bot in the foreground: watch it play, Ctrl-C to disconnect
	cd $(BOT_DIR) && BOT_PART=$(PART) npm start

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
	cd $(BOT_DIR) && BOT_PART=$(PART) BOT_EXPECT_GAME=1 npm start

gateway-up: ## Start the Bot's Decider gateway (needed by bot-login-llm)
	$(COMPOSE) --profile llm up -d litellm

# Checks; never installs and never pulls. The same stance as bot-login-llm not
# booting the gateway for you: a target that quietly downloaded two gigabytes
# would be harder to reason about than one that names the command and stops.
#
# Reads the Part's own DECIDER_MODEL out of .env, because that is the name the
# Bot will actually ask the gateway for — checking a hardcoded one would pass
# while the Bot asked for something that is not there. Running both Parts on
# LLMs means running this twice, with PART= each time: they may be different
# models on different gateways.
ollama-check: ## Check Ollama is serving the model the Decider will ask for
	@model=$$(grep -E '^$(PART_UPPER)_BOT_DECIDER_MODEL=' .env 2>/dev/null | tail -1 | cut -d= -f2-); \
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
bot-login-llm: bot-deps ## Run the Bot with the LLM Decider instead of what .env says
	cd $(BOT_DIR) && BOT_PART=$(PART) $(PART_UPPER)_BOT_DECIDER=llm npm start

# No gateway-up beside it and no stockfish-check: an Engine reaches no gateway,
# which is most of the point of having one, and the engine is an npm dependency
# rather than a host service somebody has to start. A missing one says so and
# names `cd bot && npm install`.
bot-login-stockfish: bot-deps ## Run the Bot with the Stockfish Decider instead of what .env says
	cd $(BOT_DIR) && BOT_PART=$(PART) $(PART_UPPER)_BOT_DECIDER=stockfish npm start

# Nothing to start, nothing to pull and no keys to read: the Search is this
# repo's own package (`search/`), wired in by path, and its budget is fixed in
# `bot/src/decider/searching.ts` rather than in `.env`. `bot-modules` is what
# symlinks it, so a fresh clone needs the same `npm install` as the rest.
bot-login-search: bot-deps ## Run the Bot with this repo's own Search instead of what .env says
	cd $(BOT_DIR) && BOT_PART=$(PART) $(PART_UPPER)_BOT_DECIDER=search npm start

# The Search shortlisting and an LLM choosing from the Shortlist, which is both
# halves at once: it needs the `search/` package *and* the gateway, so it is the
# one login target where `make gateway-up` is a prerequisite you have to have run
# — not started here, for the reason `bot-login-llm` does not start it either.
bot-login-guided: bot-deps ## Run the Bot with the Search shortlisting and an LLM choosing
	cd $(BOT_DIR) && BOT_PART=$(PART) $(PART_UPPER)_BOT_DECIDER=guided npm start

# Needs no `docker compose up`, no seeded Users and no Gateway unless the
# Decider being assessed is the `llm` one: the bench opens no browser, logs
# nobody in, starts no Game and never touches the server. PART= names the
# DECIDER block it reads and nothing more — an Assessment has no Part in the
# glossary's sense, because it logs nobody in.
#
# It measures a Decider and never a Bot. `make bot-login` is still the only
# thing that says a Decider works through the UI.
#
# `SHARDS=8` cuts the Suite into eight Shards, one process each, and is how an
# 800-Position Suite stops being an afternoon. The Assessment it writes measures
# no latency, because the eight processes compete for the same cores — so a
# latency number still comes from `SHARDS=1` (ADR-0021).
assess: bot-modules ## Put a Part's Decider through a Suite and write an Assessment
	cd $(BOT_DIR) && BOT_PART=$(PART) npm run --silent assess -- $(SUITE) --shards $(SHARDS)

# Two Assessments in, one verdict out, and it declines rather than caveats: two
# over different Suites get a refusal and no numbers at all, and two whose 95%
# intervals overlap get "not a real difference" rather than a hedged one. Cost is
# heavy-tailed, so two Assessments of one unchanged Decider differ — often by
# more than the change somebody is trying to see.
assess-compare: ## Compare two Assessments: make assess-compare A=<dir> B=<dir>
	@test -n "$(A)" -a -n "$(B)" || \
		(echo 'usage: make assess-compare A=bot/eval/results/<stamp>-<decider> B=...' && exit 1)
# `abspath`, not `$(CURDIR)/`: the target runs from bot/, so a path relative to
# the repo root has to be resolved before the cd — and prefixing CURDIR would
# mangle the absolute path somebody pasted out of the log line that printed it.
	cd $(BOT_DIR) && npm run --silent compare -- "$(abspath $(A))" "$(abspath $(B))"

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

# --- infra: vLLM on the box, reached over SSM ---
#
# There is no vllm-down. `make tf-down` destroys the box, which is the only
# teardown that stops the bill; stopping the unit would leave the box running.
#
# vllm-up and vllm-tunnel need the AWS CLI *and* session-manager-plugin, a
# separate install that is not there by default. Both check for both and print
# the install command without installing anything — the stance `make
# ollama-check` takes. vllm-check needs neither: it talks to the near end of the
# tunnel, on this laptop, with curl.
.PHONY: vllm-up vllm-tunnel vllm-check ssm-deps

VLLM_PORT := 8000

# 127.0.0.1 and never `localhost`. The backend publishes the same port 8000, and
# Docker binds it on the IPv6 wildcard while session-manager-plugin binds IPv4
# loopback only. `localhost` resolves to ::1 first on macOS, so a `localhost`
# check reaches the backend, gets a 404 for /v1/models, and reports "no tunnel"
# about a tunnel that is up and serving.
VLLM_HOST := 127.0.0.1

# No `## `: a dependency, not something a person types.
ssm-deps:
	@if ! command -v aws >/dev/null 2>&1; then \
		echo "no AWS CLI on PATH"; \
		echo "  install:  brew install awscli"; \
		exit 1; \
	fi; \
	if ! command -v session-manager-plugin >/dev/null 2>&1; then \
		echo "no session-manager-plugin on PATH — the AWS CLI alone cannot open an SSM session"; \
		echo "  install:  brew install --cask session-manager-plugin"; \
		exit 1; \
	fi

# The script goes over as base64 so that nothing in it has to survive JSON
# quoting twice. The exit status is read and reported: a target that printed a
# command's output without checking how it ended is the mistake
# infra/ssh-check.sh made once.
vllm-up: ssm-deps ## Install and start vLLM on the box (pushes infra/provision-vllm.sh over SSM)
	@set -euo pipefail; \
	id=$$($(TF) output -raw instance_id); \
	script=$$(base64 < infra/provision-vllm.sh | tr -d '\n'); \
	echo "pushing infra/provision-vllm.sh to $$id"; \
	cmd=$$(aws ssm send-command \
		--instance-ids "$$id" \
		--document-name AWS-RunShellScript \
		--comment "provision vllm" \
		--timeout-seconds 600 \
		--parameters executionTimeout=3600,commands="[\"echo $$script | base64 -d > /tmp/provision-vllm.sh\",\"bash /tmp/provision-vllm.sh\"]" \
		--query Command.CommandId --output text); \
	echo "command $$cmd — a first run fetches ~6.4G of weights, so give it twenty minutes"; \
	waited=0; \
	while :; do \
		status=$$(aws ssm get-command-invocation --command-id "$$cmd" --instance-id "$$id" --query Status --output text 2>/dev/null || echo Unreadable); \
		case "$$status" in \
			Pending|InProgress|Delayed|Unreadable) printf '.'; sleep 10; waited=$$((waited + 10)) ;; \
			*) echo; break ;; \
		esac; \
		if [ "$$waited" -ge 1800 ]; then \
			echo; \
			echo "FAIL: gave up after 30 minutes with the command still $$status."; \
			echo "  A status that never moves usually means this is not reading the box at all:"; \
			echo "    aws ssm get-command-invocation --command-id $$cmd --instance-id $$id"; \
			echo "    aws ssm describe-instance-information   # does SSM see the box?"; \
			exit 1; \
		fi; \
	done; \
	aws ssm get-command-invocation --command-id "$$cmd" --instance-id "$$id" \
		--query StandardOutputContent --output text; \
	if [ "$$status" != Success ]; then \
		aws ssm get-command-invocation --command-id "$$cmd" --instance-id "$$id" \
			--query StandardErrorContent --output text; \
		echo "FAIL: provision ended $$status"; \
		exit 1; \
	fi; \
	echo "vLLM is serving. Next: make vllm-tunnel, in its own terminal"

# Foreground and blocking, like bot-login, for the reason ADR-0011 gives: a
# backgrounded session that dies quietly is indistinguishable from a slow
# Decider, and ADR-0008 turns a slow Decider into a lost Game.
vllm-tunnel: ssm-deps ## Forward box:8000 to localhost:8000 (foreground — Ctrl-C ends it)
	@set -euo pipefail; \
	id=$$($(TF) output -raw instance_id); \
	echo "box:$(VLLM_PORT) -> localhost:$(VLLM_PORT) on $$id — Ctrl-C to end"; \
	aws ssm start-session \
		--target "$$id" \
		--document-name AWS-StartPortForwardingSession \
		--parameters '{"portNumber":["$(VLLM_PORT)"],"localPortNumber":["$(VLLM_PORT)"]}'

# Never installs, never pulls. Reads the Part's own DECIDER_MODEL out of .env
# the way ollama-check does, because that is the name the Bot will actually ask
# the gateway for. The two failures — nothing answering, and a box serving
# something else — are reported separately and never as each other, which is
# what ssh-check.sh learned the hard way.
vllm-check: ## Check the tunnel is up and the box serves the model the Decider asks for
# The fallback with no .env is this target's own model and not .env.example's
# committed llama3.2:3b, which is the one place it reads differently from
# ollama-check: a box serving the laptop's Ollama tag would be a wrong answer
# here, not a passing one.
	@model=$$(grep -E '^$(PART_UPPER)_BOT_DECIDER_MODEL=' .env 2>/dev/null | tail -1 | cut -d= -f2-); \
	model=$${model:-llama3.2-3b-vllm-ec2}; \
	if ! served=$$(curl -fsS --max-time 10 http://$(VLLM_HOST):$(VLLM_PORT)/v1/models 2>/dev/null); then \
		echo "no tunnel: nothing answers http://$(VLLM_HOST):$(VLLM_PORT)/v1/models"; \
		echo "  box:      make tf-up"; \
		echo "  serving:  make vllm-up"; \
		echo "  tunnel:   make vllm-tunnel   (leave it running in its own terminal)"; \
		exit 1; \
	fi; \
	if ! echo "$$served" | grep -q "\"$$model\""; then \
		names=$$(echo "$$served" | sed -n 's/.*"id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p'); \
		echo "the tunnel is up, but the box is not serving $$model"; \
		echo "  it serves:                    $${names:-nothing}"; \
		echo "  $(PART_UPPER)_BOT_DECIDER_MODEL asks for:   $$model"; \
		exit 1; \
	fi; \
	echo "the box is serving $$model"

# --- the training toolchain (training/) -------------------------------------
#
# Deliberately plain `python3`, not the repo's venv and not a GPU: the whole
# point of these suites is that they run anywhere, in CI and on a laptop with
# no torch installed (ADR-0026). Nothing in here trains anything.

.PHONY: training-test
training-test: ## Run the training toolchain's test suites (no GPU, no torch needed)
	python3 -I training/test_v6.py
	python3 -I training/test_train.py
	python3 -I training/test_publish.py
	python3 -I training/test_kaggle_run.py

# One curve point, started on Kaggle's free GPU and running headless:
#   make train-point POINT=10k SET=sets/train-10k.jsonl VALID=sets/held-out.jsonl
# Add DRY=--dry-run to stage and print without uploading anything.
.PHONY: train-point train-status train-fetch
train-point: ## Start a curve point on Kaggle: make train-point POINT=10k SET=... VALID=...
	python3 -I training/kaggle_run.py --point $(POINT) --set $(SET) --valid $(VALID) $(DRY)

train-status: ## Ask Kaggle how a point's run is going: make train-status POINT=10k
	python3 -I training/kaggle_run.py --point $(POINT) --status

train-fetch: ## Download a finished point: make train-fetch POINT=10k
	python3 -I training/kaggle_run.py --point $(POINT) --fetch
