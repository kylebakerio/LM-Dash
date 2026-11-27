#!/usr/bin/env python3
# TRANSITIONAL-BENCH (2026-11-26): the live API is the bench plugin's, plugins/bench/public/live_server.py. This path
# runs it (same process, same environment) for pm2's `live` as it was registered before the move (script
# public/live_server.py; ecosystem.config.js names the new path). It goes once pm2 runs the new one.
import os, runpy

runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'plugins', 'bench', 'public', 'live_server.py'), run_name='__main__')
