# ChampionsEnjoyer — Pokémon Champions Team Lab

Build, analyze, and evolve teams right in the browser: **[https://championenjoyer.github.io/ChampionsEnjoyer/](https://championenjoyer.github.io/ChampionsEnjoyer/)**

The browser app saves evolution checkpoints automatically (~12 seconds) so you can resume if a tab pauses. On phones and iPads, though, locking the screen or switching apps suspends browser tabs.

## What the lab can do

- **Build or fill a team.** New teams start empty. Pick Pokémon one at a time, or tap **Fill** and the lab adds Pokémon that cover your team's weak types and its missing roles (speed control, Fake Out, Intimidate), with an item and four moves on each.
- **Evolve.** Tries small legal changes and keeps one only if it beats your current team on fresh games. With *Any legal Pokémon* on, it can also swap in Pokémon that are not on the top teams; every swap must pass a second test on 1,200 new games (z of at least 1.645) before it is kept.
- **Mega check** (Roster tab). Tests whether the Mega Stone beats the best other item for a Pokémon.
- **Counter test** (Roster tab). Lets the most used teams adapt to yours, then measures how much your win rate falls against them on new games. A stress test, not a forecast.
- **Opponent play.** Both sides are played by the same game AI: a one-turn lookahead with open team sheets. It now uses Tailwind, Trick Room, Fake Out, redirection and Helping Hand the way players do. It does not bluff, scout or learn, so treat win rates as a comparison between teams, not as a prediction of ladder results.

## Run long evolutions & tournaments with your screen off (free, on your own GitHub)

If you want a search to finish while your device is locked or closed, run it in your own free GitHub account using GitHub Actions—no server or credit card needed.

### One-time setup
1. **[Fork this repository](https://github.com/ChampionEnjoyer/ChampionsEnjoyer/fork)** to your own GitHub account (keep the fork **Public** so GitHub Actions stays free).
2. In **your fork**, open the **Actions** tab.
3. Because GitHub disables workflows on new forks by default, click **"I understand my workflows, go ahead and enable them."**

### Running a team
1. In your fork, open **`evolve-input.txt`** → click the **pencil (Edit)** icon → replace its contents with your team exported from Champions Lab (or Pokémon Showdown) → click **Commit changes**.
2. Go to **Actions** → select **Evolve or tournament (background run)** on the left → click **Run workflow**.
3. Keep the default branch (`main`) and choose your settings:
   - **mode:** `evolve` (targeted tweaks) or `tournament` (broader elimination search)
   - **budget:** must match `mode`
     - For `evolve`: `quick`, `standard`, or `thorough`
     - For `tournament`: `sprint`, `focused`, or `rigorous`
   - **star:** optional Pokémon species name that must stay on the team (blank for none)
   - **share:** minimum % of games the star is picked in (`10` to `100`, default `35`)
   - **allow_swap:** allow replacing a Pokémon with a different species
   - **field:** leave blank for all meta teams (or enter a small number like `3` for a quick test)
4. Click the green **Run workflow** button. You can safely close your browser or lock your device.

### Getting your results
When the run turns green, open it and scroll to the **Summary** section to view the win rates, accepted changes, and the **Evolved team** export block. Copy that block and import it back into the website using **Paste a team**.

At the bottom of the run page, you can also download the **`evolve-result-<run_id>`** artifact (kept for 30 days) containing `summary.md`, `original-team.txt`, `evolved-team.txt`, and `result.json`.

### Notes
- **Long runs:** The workflow stops itself at 110 minutes (inside a 120-minute job) and writes the best unvalidated candidate found so far if it hasn't finished. If a `rigorous` tournament needs more time, edit `.github/workflows/evolve.yml` in your fork and raise `timeout-minutes` up to `360` and `DEADLINE_MIN` up to `"345"`.
- **No auto-commits:** Nothing is written back to your fork's files automatically; results live in each run's Summary and artifact.
- **Updates:** If this main repo adds meta or engine updates, click **Sync fork** at the top of your fork to pull them in (you may need to re-paste your team into `evolve-input.txt` afterward).
