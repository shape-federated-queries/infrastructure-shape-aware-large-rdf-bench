# Deploy the LargeRDFBench QLever SPARQL endpoints, one per Virtual Wall node.
# The topology (dataset -> node) comes from INVENTORY; MODE picks the QLever
# cache mode (experiment: cache off, shapes: cache on).

INVENTORY ?= inventory.yml
MODE ?= experiment
# Restrict the shapes targets to some datasets, e.g. LIMIT=SWDFood or LIMIT=SWDFood,GeoNames
LIMIT ?=
LIMIT_ARG := $(if $(LIMIT),--limit $(LIMIT))
# Restrict the benchmark to some experiments, e.g. EXPERIMENTS=authority/iri_regex,class_authority/baseline
EXPERIMENTS ?=
EXPERIMENTS_ARG := $(if $(EXPERIMENTS),-e experiments=$(EXPERIMENTS))
# Restrict the benchmark to some queries (a dry run), e.g. ONLY=B4,S1
ONLY ?=
ONLY_ARG := $(if $(ONLY),-e bench_only=$(ONLY))
# The dry run (make dry-run): a few experiments, quick queries and one measured run, overridable with EXPERIMENTS=,
# ONLY= and REPETITIONS=
DRY_EXPERIMENTS := authority/baseline,class_authority/baseline
DRY_ONLY := S1,C4
DRY_REPETITIONS := 1
PLAYBOOKS := deploy.yml serve.yml shapes.yml shapes-progress.yml shapes-results.yml \
	bench-check.yml shape-index.yml fedup-summary.yml fedup-progress.yml fedup-results.yml \
	client.yml bench.yml bench-progress.yml bench-results.yml bench-partial.yml endpoints-check.yml endpoints-restart.yml \
	ask-reach.yml ask-reach-progress.yml ask-reach-results.yml inputs.yml

# Ansible runs from this repo's uv project (pyproject.toml, uv.lock), pinned to the
# ansible-core that still manages the wall's Python 3.8 nodes.
UV_RUN := uv run --frozen

.PHONY: deps ping check deploy serve health stop shapes shapes-progress shapes-results \
	bench-check shape-index fedup-summary fedup-progress fedup-results client bench bench-progress bench-results \
	endpoints-check endpoints-restart dry-run bench-partial ask-reach ask-reach-progress ask-reach-results inputs

deps:        # Install the Ansible collections this repo needs
	$(UV_RUN) ansible-galaxy collection install -r requirements.yml

ping:        # Reachability of all machines (endpoints and benchmark client)
	$(UV_RUN) ansible all -i $(INVENTORY) $(LIMIT_ARG) -m ping

check:       # Syntax-check every playbook
	@for pb in $(PLAYBOOKS); do $(UV_RUN) ansible-playbook -i $(INVENTORY) --syntax-check $$pb; done

deploy: deps # Provision the nodes, download the data, index and serve every endpoint in MODE
	$(UV_RUN) ansible-playbook -i $(INVENTORY) -e qlever_mode=$(MODE) deploy.yml

serve:       # Restart every endpoint in MODE (index reused; needs a completed deploy)
	$(UV_RUN) ansible-playbook -i $(INVENTORY) -e qlever_mode=$(MODE) serve.yml

health:      # Per container: status, cache mode, restart count, OOM-killed
	$(UV_RUN) ansible qlever -i $(INVENTORY) -m shell -a 'for c in $$(docker ps -aq --filter name=^qlever-); do docker inspect -f "{% raw %}{{.Name}} {{.State.Status}} mode={{index .Config.Labels \"qlever.mode\"}} restarts={{.RestartCount}} oom_killed={{.State.OOMKilled}}{% endraw %}" $$c; done'

stop:        # Remove every QLever container (indexes and data are kept)
	$(UV_RUN) ansible qlever -i $(INVENTORY) -m shell -a 'docker rm -f $$(docker ps -aq --filter name=^qlever-) 2>/dev/null || true'

shapes:          # Generate and verify the shapes on every node, detached (QLever in shapes mode)
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(LIMIT_ARG) shapes.yml

shapes-progress: # Per node: DONE, FAILED (exit code), running or not started, and the last log lines
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(LIMIT_ARG) shapes-progress.yml

shapes-results:  # Fetch the shapes of every DONE node into results/shapes/ and serve it in experiment mode again
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(LIMIT_ARG) shapes-results.yml

inputs:          # Fetch the queries and the official results from Zenodo into inputs/ (md5-checked)
	$(UV_RUN) ansible-playbook -i $(INVENTORY) inputs.yml

bench-check: inputs # Preflight on the laptop: every experiment has the official shapes of every dataset, none NOT exact
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(EXPERIMENTS_ARG) bench-check.yml

shape-index:     # Build the committed shape index of every experiment from the official shapes, on the laptop (once)
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(EXPERIMENTS_ARG) shape-index.yml

fedup-summary:   # Compute the FedUP summary of every dataset on its own node, detached
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(LIMIT_ARG) fedup-summary.yml

fedup-progress:  # Per node: DONE, FAILED (exit code), running or not started, and the last log lines
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(LIMIT_ARG) fedup-progress.yml

fedup-results:   # Fetch the FedUP summaries into results/summaries/fedup/ and merge them into fedup-h0.nq
	$(UV_RUN) ansible-playbook -i $(INVENTORY) fedup-results.yml

ask-reach: inputs endpoints-check # Compute the ASK reach of every experiment's shape index on the client, detached
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(EXPERIMENTS_ARG) ask-reach.yml

ask-reach-progress: # The client's ASK reach: DONE, FAILED, running or not started, the experiments done and their time
	$(UV_RUN) ansible-playbook -i $(INVENTORY) ask-reach-progress.yml

ask-reach-results:  # Fetch the ASK reach into results/shape-index-official/ (to commit), once it is DONE
	$(UV_RUN) ansible-playbook -i $(INVENTORY) ask-reach-results.yml

client:          # Provision the benchmark client: Node.js, Bun, Comunica at its commit (built) and fedbench
	$(UV_RUN) ansible-playbook -i $(INVENTORY) client.yml

endpoints-check:   # Every endpoint in experiment mode, answering ASK and a SELECT from the client, with its times
	$(UV_RUN) ansible-playbook -i $(INVENTORY) endpoints-check.yml

endpoints-restart: # Restart every endpoint (same mode and index), wait until it answers, then endpoints-check
	$(UV_RUN) ansible-playbook -i $(INVENTORY) endpoints-restart.yml

bench: bench-check endpoints-check # Start the benchmark on the client, detached: ASK reach, runs, report
	$(UV_RUN) ansible-playbook -i $(INVENTORY) $(EXPERIMENTS_ARG) $(ONLY_ARG) bench.yml

dry-run: bench-check endpoints-check # The benchmark on DRY_EXPERIMENTS and DRY_ONLY, detached; then bench-progress
	$(UV_RUN) ansible-playbook -i $(INVENTORY) -e experiments=$(or $(EXPERIMENTS),$(DRY_EXPERIMENTS)) \
		-e bench_only=$(or $(ONLY),$(DRY_ONLY)) -e bench_repetitions=$(or $(REPETITIONS),$(DRY_REPETITIONS)) bench.yml

bench-progress:  # The client's run: DONE, FAILED, running or not started, the last log lines, the steps done, and the
                 # (engine, query) pairs done of all, timeouts, errors, rough end time
	$(UV_RUN) ansible-playbook -i $(INVENTORY) bench-progress.yml

bench-partial:   # Fetch what the running run has produced so far, with a report of it, into results/bench/<stamp>-partial/
	$(UV_RUN) ansible-playbook -i $(INVENTORY) bench-partial.yml

bench-results:   # Fetch the latest run into results/bench/<stamp>/: report, run.json, timings, log, ASK reach
	$(UV_RUN) ansible-playbook -i $(INVENTORY) bench-results.yml
