# Project rules
- Never run `wrangler deploy`. Deploy only by git push to main, and ask me before pushing.
- Never run D1 commands with --remote without asking me first.
- Never put secrets in code, wrangler.jsonc or chat. Secrets go in Worker Secrets or .dev.vars.
- .wrangler, .dev.vars, node_modules, .git, migrations, src, README.md and config files must stay in BOTH .gitignore (where relevant) and .assetsignore.
- After every deploy, check that internal files (wrangler.jsonc, .wrangler/, migrations/) return 404 on the live site.
- Explain what each command does before running it. I'm learning.
