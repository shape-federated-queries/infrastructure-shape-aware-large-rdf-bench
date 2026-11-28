# Deploy the LargeRDFBench QLever SPARQL endpoints, one per Virtual Wall node.
# The topology (dataset -> node) comes from INVENTORY; MODE picks the QLever
# cache mode (experiment: cache off, shapes: cache on).

INVENTORY ?= inventory.yml
MODE ?= experiment
# Restrict the shapes targets to some datasets, e.g. LIMIT=SWDFood or LIMIT=SWDFood,GeoNames
LIMIT ?=
LIMIT_ARG := $(if $(LIMIT),--limit $(LIMIT))
PLAYBOOKS := deploy.yml serve.yml shapes.yml shapes-progress.yml shapes-results.yml

# Ansible runs from this repo's uv project (pyproject.toml, uv.lock), pinned to the
# ansible-core that still manages the wall's Python 3.8 nodes.
UV_RUN := uv run --frozen

.PHONY: deps ping check deploy serve health stop shapes shapes-progress shapes-results

deps:        # Install the Ansible collections this repo needs
	$(UV_RUN) ansible-galaxy collection install -r requirements.yml

ping:        # Reachability of all machines
	$(UV_RUN) ansible qlever -i $(INVENTORY) -m ping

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
