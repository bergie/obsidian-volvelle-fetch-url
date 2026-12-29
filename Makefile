# obsidian-volvelle-fetch-url — POSIX make entry point
# Layout: lib/ (shared pure modules), plugins/fetch-url/ (the plugin)
# Targets: plugins/fetch-url/main.js, check (tsc --checkJs), test, lint, clean

NODE ?= node
BIN := node_modules/.bin
BIOME ?= $(BIN)/biome

LIB := $(wildcard lib/*.js)
PLUG := plugins/fetch-url
UI := $(wildcard $(PLUG)/src/*.js)
TESTS := $(wildcard test/test-*.mjs)

.PHONY: all check test lint clean

all: $(PLUG)/main.js

$(PLUG)/main.js: $(UI) $(LIB) node_modules/.install-stamp
	$(BIN)/esbuild $(PLUG)/src/main.js --bundle --outfile=$@ \
		--format=cjs --platform=browser --charset=utf8 \
		--external:obsidian --external:electron \
		--external:node:fs --external:node:path --external:node:os

node_modules/.install-stamp: package.json
	npm install --no-audit --no-fund
	@npm install-scripts approve esbuild >/dev/null 2>&1 || true
	@npm rebuild esbuild >/dev/null 2>&1 || true
	touch $@

check: node_modules/.install-stamp
	$(BIN)/tsc --noEmit --checkJs --target es2022 --module nodenext \
		--moduleResolution nodenext --strict --allowJs --types node

test: node_modules/.install-stamp $(PLUG)/main.js
	@for t in $(TESTS); do \
		echo "== $$t"; $(NODE) $$t || exit 1; \
	done

lint:
	$(BIOME) check --write lib $(PLUG)/src test scripts

clean:
	rm -f $(PLUG)/main.js
