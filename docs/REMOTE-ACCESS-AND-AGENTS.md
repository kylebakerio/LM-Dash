# Remote access and agent chats

The easy way is the setup wizard. It asks a few questions and does the password, Tailscale and agent-chat steps for you:

- in a terminal on the dashboard's machine: `lmdash-cli setup` (from a checkout: `node dash-cli/cli.js setup`)
- or in a browser **on that same machine**: `http://127.0.0.1:3000/setup` (the page says so on first start)

For remote access, Tailscale (section 3) is all most people need. Your own domain on Cloudflare (section 4) is
optional and advanced: you do it by hand with this guide.

This guide is the same thing by hand, and explains what each choice means.

---

## 1. Start safe: this machine only

LM-Dash can start programs on your computer. Until you choose otherwise, keep it on this machine only.

1. In `dashboard.config.json` (next to `server4.js`), set:

   ```json
   "listenHost": "127.0.0.1"
   ```

2. Restart the dashboard. Its only address is now `http://127.0.0.1:3000`.

**Never** open port 3000 on your router or firewall to the internet. Use one of the two ways below instead.

---

## 2. The dashboard password

Anyone with this password can start and stop models, run the commands LM-Dash knows, and (if you turn them on) use
agent chats, which can run any command on this computer. Treat it like your login password.

- It lives in a file only you can read: `~/.config/ai-dashboard/tunnel-password`.
- `dashboard.config.json` names that file: `"remoteAccess": { "passwordFile": "~/.config/ai-dashboard/tunnel-password" }`.
- Once that is set, the dashboard asks for the password **on every address**: this machine, your network, your tailnet,
  the tunnel. Your browser remembers the login for 30 days.

**Set or change it** (the wizard can generate one for you), by hand:

```bash
mkdir -p ~/.config/ai-dashboard && chmod 700 ~/.config/ai-dashboard
read -rs -p 'new dashboard password: ' P; echo
printf '%s' "$P" > ~/.config/ai-dashboard/tunnel-password; unset P
chmod 600 ~/.config/ai-dashboard/tunnel-password
```

Then restart the dashboard. `lmdash-cli` on the same machine reads the file itself; scripts send it as
`Authorization: Bearer <password>`.

---

## 3. Remote access with Tailscale (recommended for most people)

No domain and no open port. Your own devices (laptop, phone) join a private network, your "tailnet".

1. Install Tailscale on this computer (it asks for your password):

   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   ```

2. Log in: `sudo tailscale up`. Open the link it prints and sign in.
3. Install the Tailscale app on your phone or other computer and sign in with the same account.
4. Let the dashboard answer beyond this machine (the password from step 2 must be set first):

   ```json
   "listenHost": "0.0.0.0"
   ```

   Restart the dashboard.
5. On your other device open `http://<this computer's name>:3000`. The name is in the Tailscale app, or run
   `tailscale status` here. Enter the dashboard password.

   If it says "This dashboard does not answer to that name", add that name to `dashboard.config.json`
   (`"allowedHosts": ["box.tail1234.ts.net"]`, your own name) and restart. The wizard does this for you.

The wizard does steps 1, 2 and 4 for you: it shows the install command, runs `tailscale up` with its login link, and
allows the tailnet name. Then it checks that the dashboard answers at its tailnet address and asks for its password
there. To check again after a restart: `lmdash-cli setup --check`, or **Check from the tailnet** on the setup page.

---

## 4. Advanced, optional: Cloudflare (a web address on your own domain)

You do not need this if Tailscale works for you. Use it only if you already have a domain on Cloudflare. It gives you `https://dash.example.com` with two locks:
Cloudflare asks for your email first (it mails you a code), then the dashboard asks for its password.

Cloudflare's quick tunnels (the random `trycloudflare.com` addresses) cannot have the email lock. Do not leave one
running.

Do these steps by hand. (The wizard also has an automated Cloudflare setup, folded under "Advanced", option `x` in
the terminal. It is **experimental: not yet tested against a real Cloudflare account**. Prefer these steps.)

1. **Install cloudflared**: see Cloudflare's "Downloads" page for cloudflared and pick your system's package.
2. **Create the tunnel**:

   ```bash
   cloudflared tunnel login                  # opens a browser: pick your domain
   cloudflared tunnel create lmdash          # prints the tunnel ID and its credentials file
   cloudflared tunnel route dns lmdash dash.example.com
   ```

3. **Write its config**, `~/.cloudflared/lmdash.yml` (use your tunnel ID and your home folder):

   ```yaml
   tunnel: <TUNNEL-ID>
   credentials-file: /home/<you>/.cloudflared/<TUNNEL-ID>.json
   ingress:
     - hostname: dash.example.com
       service: http://127.0.0.1:3000
     - service: http_status:404
   ```

4. **Turn on the email lock (Cloudflare Access) before you start the tunnel.**
   1. Open `https://one.dash.cloudflare.com`. The first time it asks for a team name and a plan: pick the **Free** plan.
   2. Go to **Access > Applications > Add an application** and choose **Self-hosted** (it may read "Self-hosted and
      private").
   3. Name it `LM-Dash`. Under public hostname, enter `dash.example.com`.
   4. Under policies choose **Create new policy**. A panel opens. Its **Policy rules** are at the **top** of that panel:
      under **Include**, set **Selector** to **Emails** and **Value** to your email. Set the action to **Allow**. Save.
   5. Under login methods, keep **One-time PIN**. Save the application.

   Careful: pressing **Escape** closes Cloudflare's panels **without saving**.
5. **Tell the dashboard** to start the tunnel itself, in `dashboard.config.json`:

   ```json
   "remoteAccess": {
     "passwordFile": "~/.config/ai-dashboard/tunnel-password",
     "tunnelConfig": "~/.cloudflared/lmdash.yml",
     "url": "https://dash.example.com",
     "autoStart": true
   }
   ```

   Restart the dashboard.
6. **Test it** in a private browser window: open `https://dash.example.com`. Cloudflare asks for your email, then
   mails you a code. After the code, the dashboard asks for its password.

To undo it by hand: delete the Access application, the DNS record and the tunnel in Cloudflare's dashboard, and remove
`tunnelConfig`/`autoStart` from `dashboard.config.json`. (The experimental automated setup has its own undo,
`lmdash-cli setup --undo-cloudflare`, which deletes only what it made.)

---

## 5. Agent chats

An agent chat is a chat in the dashboard where an AI agent ([opencode](https://opencode.ai)) works in one of your
folders. It can read and change files and run commands, using the model the dashboard is running. Agent chats are
off until you do the steps below.

1. **Install opencode** on the dashboard's machine:

   ```bash
   curl -fsSL https://opencode.ai/install | bash
   ```

   The dashboard also notices Claude Code (`claude`) and Antigravity (`agy`) if they are installed. opencode and Claude
   Code can run agent chats (agy cannot yet). Claude Code uses its OWN token, never your sign-in: run
   `claude setup-token` and save the token it prints to `~/.config/ai-dashboard/claude-agent-token` (`chmod 600`; another
   file: `"opencode": {"claudeTokenFile": "..."}`). Until that file exists the Agent picker shows Claude as needing set-up.
   A Claude chat asks you in the chat (Allow / Deny) before `git push`, `pkill` or `killall`, and before anything else
   that needs approval; a question left unanswered for 30 minutes is denied.
   With the bench plugin, `"labManager": {"dir": "...", "inbox": "...", "thread": "..."}` adds one pinned "Lab manager"
   chat in that folder (not under `agentDirs`): one long thread whatever agent runs it, fed with the lines a watcher
   appends to the inbox file. Its "yolo" box and wake mode are in the chat itself.
   Every agent chat has a loop guard (the benchmark harness's rule): a reply that repeats the same block is stopped
   with a note and nudged once; a second loop stops the turn (`"opencode": {"loopGuard": {"off": true}}` turns it off).
   With a local model and none running, the settings offer to take over a lane or launch a saved profile
   (`"opencode": {"launchProfile": "<saved profile>", "launchRamGiB": {"<saved profile>": 56}}` sets the default).
2. **Choose the folders agents may work in**, in `dashboard.config.json`:

   ```json
   "agentDirs": ["~/code"]
   ```

   Chats can only open in these folders or folders inside them. Restart the dashboard.
3. **Set the passphrase** (typed twice, not shown):

   ```bash
   lmdash-cli agent-passphrase
   ```

   Only a scrambled copy (a salted hash) is kept, in `~/.config/ai-dashboard/opencode-gate.json`.
4. **Open an agent chat.** In the chat, click the **agent** button next to "Thinking". Turn agent mode on, pick a
   folder and save. Then start a **New chat** and send the passphrase as its first message.

   - If it matches, the chat becomes an agent chat. The folder shows at the top. The passphrase itself is not sent
     anywhere.
   - If it does not match, nothing says so: the chat simply carries on as a normal chat.
   - Every new agent chat starts with the passphrase.

**How the agent works with you** (a machine set up from the 8 GB kit, whose interaction-mode plugin is on): the agent
settings have **How the agent works**: *as autonomously as possible* (the tested mode: it never stops to ask, and lists its
assumptions and open questions at the end), *plan first* (it asks its questions in one round, then works on its own) or
*interactive* (it asks as questions come up). In the last two its questions show in the chat with their options: click
one or type an answer (no answer in 30 minutes: it goes on with its best judgment). A new chat starts in the mode last
picked in the terminal (`llm-launch`), else autonomous; a change applies from the chat's next message. The tab above the
chat says the mode in a word. In `lmdash-cli`'s Chat: `/mode`.

**What the agent may do.** By default it may do everything without asking ("allow everything"). If you set
**ask before edits and commands** (the agent button's settings, or `"opencode": { "permissions": "ask" }` in the
config), it asks first, and you answer with buttons in the chat. Keep your work in git: opencode also keeps snapshots,
so changes can be undone.

**Several chats at once.** Each chat has its own session, and they can run side by side, in different folders. They
show in **Chat history** (a dot means working). A reloaded page picks up where it was. A chat belongs to the browser
that opened it. One left alone for 12 hours is closed.

**Where things live** (all on this machine, readable by you only):

- `~/.config/ai-dashboard/opencode-gate.json`: the passphrase's hash.
- `~/.config/ai-dashboard/opencode/chats.json`: the open chats (ids and folders, no text).
- `~/.config/ai-dashboard/opencode/launches/`: the opencode settings each chat used.
- opencode's own conversation history, in its usual place (`~/.local/share/opencode`).

**Optional extras.** opencode plugins (a task driver, a system prompt, its sidebar) can be named under
`"opencode"` in the config: `driver`, `systemPromptPlugin` with `prompt`, `sidebar`. Each one is used only if you
name it.

**Turn it all off.** To stop at once, delete `~/.config/ai-dashboard/opencode-gate.json`. Open agent chats stop
answering and no new ones can start. To turn the feature off for good, remove `agentDirs` and restart.

---

## What the dashboard does for you

- The setup page and its API answer only on this machine. Requests through the tunnel, Tailscale or your network are
  refused.
- It answers only to its own names (localhost, this machine's addresses and name, your tunnel's address). Add others
  under `"allowedHosts"`.
- Changes from other websites are refused, so a page you visit cannot act on the dashboard.
- It starts only the engines it knows: your configured llama-server builds, Strata/Maya installs and hipfire. Add any
  other program under `"launchBinaries"`.
