#!/usr/bin/env python3
# TRANSITIONAL (2026-11-27): the live API is the site repo's own live_server.py; its folder is dashboard.config.json
# "publicSiteDir" (or $PUBLIC_SITE_DIR), as public/sitedir.js reads it. This path runs it (same process, same environment)
# for pm2's `live` as it was registered. It goes once pm2 runs the site's file.
import json, os, runpy, sys

here = os.path.dirname(os.path.abspath(__file__))
site = os.environ.get('PUBLIC_SITE_DIR')
if not site:
    try:
        site = json.load(open(os.path.join(here, '..', 'dashboard.config.json'))).get('publicSiteDir')
    except (OSError, ValueError):
        site = None
if not site:
    sys.exit('public/live_server.py: no public site configured: set dashboard.config.json "publicSiteDir" (or PUBLIC_SITE_DIR)')
runpy.run_path(os.path.join(os.path.abspath(os.path.expanduser(site)), 'live_server.py'), run_name='__main__')
